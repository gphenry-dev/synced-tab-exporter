// ── Helpers ────────────────────────────────────────────────────────────────

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, '-').slice(0, -1);
}

function download(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function showStatus(msg) {
  const el = document.getElementById('status');
  el.textContent = '✓ ' + msg;
  el.style.display = 'block';
  clearTimeout(el._timer);
  el._timer = setTimeout(() => { el.style.display = 'none'; }, 3500);
}

function getDomain(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); }
  catch { return ''; }
}

function csvEscape(val) {
  const s = String(val ?? '');
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsvRow(cells) { return cells.map(csvEscape).join(','); }

function tabCount(n) { return `${n} tab${n !== 1 ? 's' : ''}`; }

// ── Favicon ────────────────────────────────────────────────────────────────

const SKIP_FAVICON_SCHEMES = new Set([
  'chrome:', 'chrome-extension:', 'brave:', 'file:', 'about:', 'data:', 'javascript:',
]);

function getFaviconUrl(url) {
  try {
    const p = new URL(url);
    if (SKIP_FAVICON_SCHEMES.has(p.protocol)) return null;
    return `${p.origin}/favicon.ico`;
  } catch { return null; }
}

function makeFavicon(url) {
  const ph = document.createElement('span');
  ph.className = 'tab-favicon-placeholder';
  const src = getFaviconUrl(url);
  if (!src) return ph;
  const img = document.createElement('img');
  img.className = 'tab-favicon'; img.alt = ''; img.src = src;
  img.addEventListener('error', () => img.replaceWith(ph));
  return img;
}

// ── Spinner / state (CSP-safe) ─────────────────────────────────────────────

function showSpinner(el, label) {
  if (typeof el === 'string') el = document.getElementById(el);
  el.textContent = '';
  const wrap = document.createElement('div'); wrap.className = 'spinner-wrap';
  const spin = document.createElement('span'); spin.className = 'spinner';
  const lbl  = document.createElement('span'); lbl.className = 'spinner-label';
  lbl.textContent = label || 'Loading…';
  wrap.appendChild(spin); wrap.appendChild(lbl); el.appendChild(wrap);
}

function showStateMsg(el, lines) {
  if (typeof el === 'string') el = document.getElementById(el);
  el.textContent = '';
  const msg = document.createElement('div'); msg.className = 'state-msg';
  lines.forEach((line, i) => {
    if (i > 0) msg.appendChild(document.createElement('br'));
    msg.appendChild(document.createTextNode(line));
  });
  el.appendChild(msg);
}

// ── Data fetching ──────────────────────────────────────────────────────────

function fetchTabGroups() {
  return new Promise(resolve => {
    if (!chrome.tabGroups) return resolve({});
    chrome.tabGroups.query({}, groups => {
      const map = {};
      (groups || []).forEach(g => { map[g.id] = { name: g.title || '', color: g.color || '' }; });
      resolve(map);
    });
  });
}

async function fetchLocalTabsStructured() {
  const [tabs, groupMap] = await Promise.all([
    new Promise(r => chrome.tabs.query({}, r)),
    fetchTabGroups(),
  ]);
  const windowMap = {};
  tabs.forEach(tab => {
    if (!windowMap[tab.windowId]) windowMap[tab.windowId] = [];
    const group = (tab.groupId && tab.groupId !== -1) ? groupMap[tab.groupId] : null;
    windowMap[tab.windowId].push({
      index:       tab.index,
      title:       tab.title  || '',
      url:         tab.url    || '',
      group_name:  group ? (group.name  || null) : null,
      group_color: group ? (group.color || null) : null,
    });
  });
  return Object.entries(windowMap)
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([windowId, tabs], wi) => ({
      window_number: wi + 1,
      window_id: Number(windowId),
      tabs: tabs.sort((a, b) => a.index - b.index),
    }));
}

// ── Serialisers — local ────────────────────────────────────────────────────

function localToJson(windows) {
  return { source: 'local', windows: windows.map(w => ({
    window: w.window_number, tab_count: w.tabs.length,
    tabs: w.tabs.map(t => ({
      index: t.index, title: t.title, url: t.url,
      group_name: t.group_name ?? null, group_color: t.group_color ?? null,
    })),
  }))};
}

function localToCsvRows(windows) {
  const rows = [toCsvRow(['Source','Window','Index','Group Name','Group Color','Title','URL'])];
  windows.forEach(w => w.tabs.forEach(t => rows.push(toCsvRow([
    'local', w.window_number, t.index, t.group_name ?? '', t.group_color ?? '', t.title, t.url,
  ]))));
  return rows;
}

function localToOdsRows(windows) {
  const rows = [];
  windows.forEach(w => w.tabs.forEach(t => rows.push([
    { text: 'local' }, { text: String(w.window_number) }, { text: String(t.index) },
    { text: t.group_name ?? '' }, { text: t.group_color ?? '' },
    { text: t.title }, { text: t.url, url: t.url },
  ])));
  return rows;
}

// ── Serialisers — single remote device ────────────────────────────────────

function deviceToJson(device) {
  return { source: 'remote', device: device.deviceName || 'Unknown device',
    tab_count: countDeviceTabs(device),
    note: 'Tab group data unavailable via sync API for remote devices.',
    sessions: (device.sessions || []).map((s, si) => ({
      session_number: si + 1,
      last_modified: new Date(s.lastModified * 1000).toISOString(),
      tabs: (s.window?.tabs || []).slice().sort((a, b) => a.index - b.index)
        .map(t => ({ index: t.index, title: t.title || '', url: t.url || '' })),
    })),
  };
}

function deviceToCsvRows(device) {
  const name = device.deviceName || 'Unknown device';
  const rows = [];
  (device.sessions || []).forEach((s, si) => {
    const ts = new Date(s.lastModified * 1000).toISOString();
    (s.window?.tabs || []).slice().sort((a, b) => a.index - b.index).forEach(t => {
      rows.push(toCsvRow([name, si + 1, ts, t.index, t.title || '', t.url || '']));
    });
  });
  return rows;
}

function deviceToOdsRows(device) {
  const name = device.deviceName || 'Unknown device';
  const rows = [];
  (device.sessions || []).forEach((s, si) => {
    const ts = new Date(s.lastModified * 1000).toISOString();
    (s.window?.tabs || []).slice().sort((a, b) => a.index - b.index).forEach(t => {
      rows.push([
        { text: name }, { text: String(si + 1) }, { text: ts },
        { text: String(t.index) }, { text: t.title || '' },
        { text: t.url || '', url: t.url || '' },
      ]);
    });
  });
  return rows;
}

// ── Serialisers — combined all ─────────────────────────────────────────────

function allToJson(windows, devices) {
  return {
    local:  localToJson(windows),
    remote: devices.map(deviceToJson),
  };
}

function allToCsv(windows, devices) {
  const localHeader  = toCsvRow(['Source','Window','Index','Group Name','Group Color','Title','URL']);
  const remoteHeader = toCsvRow(['Source/Device','Session','Session Time','Index','Title','URL']);
  const localRows    = localToCsvRows(windows).slice(1); // skip header
  const remoteRows   = devices.flatMap(deviceToCsvRows);
  return [
    '# Local Tabs', localHeader, ...localRows, '',
    '# Remote Tabs', remoteHeader, ...remoteRows,
  ].join('\r\n');
}

async function allToOds(windows, devices) {
  const LOCAL_HEADERS  = ['Source','Window','Index','Group Name','Group Color','Title','URL'];
  const REMOTE_HEADERS = ['Device','Session','Session Time','Index','Title','URL'];
  const sheets = [
    { name: 'Local Tabs',  headers: LOCAL_HEADERS,  rows: localToOdsRows(windows) },
    ...devices.map(d => ({
      name: (d.deviceName || 'Device').slice(0, 31), // ODS sheet name max 31 chars
      headers: REMOTE_HEADERS,
      rows: deviceToOdsRows(d),
    })),
  ];
  return buildOds(sheets);
}

// ── Utilities ──────────────────────────────────────────────────────────────

function countDeviceTabs(device) {
  return (device.sessions || []).reduce((n, s) => n + (s.window?.tabs?.length || 0), 0);
}

const GROUP_COLOR_HEX = {
  grey: '#9e9e9e', blue: '#4f8ef7', red: '#f7634f', yellow: '#f5c542',
  green: '#38c98a', pink: '#f76fd0', purple: '#a06cf7', cyan: '#38c9c9', orange: '#f79a4f',
};

function makeGroupDot(color) {
  const dot = document.createElement('span');
  dot.style.cssText = `display:inline-block;width:7px;height:7px;border-radius:50%;` +
    `background:${GROUP_COLOR_HEX[color] || '#9e9e9e'};margin-right:3px;vertical-align:middle;flex-shrink:0`;
  return dot;
}

// ── UI components ──────────────────────────────────────────────────────────

function makeTabItem(tab, showGroup) {
  const item = document.createElement('div');
  item.className = 'tab-item';
  item.appendChild(makeFavicon(tab.url));
  const idx = document.createElement('span'); idx.className = 'tab-index';
  idx.textContent = tab.index; item.appendChild(idx);
  const title = document.createElement('span'); title.className = 'tab-title';
  title.title = tab.title || ''; title.textContent = tab.title || tab.url || '';
  item.appendChild(title);
  if (showGroup && tab.group_name) {
    const pill = document.createElement('span'); pill.className = 'group-pill';
    pill.appendChild(makeGroupDot(tab.group_color));
    pill.appendChild(document.createTextNode(tab.group_name));
    item.appendChild(pill);
  }
  const domain = document.createElement('span'); domain.className = 'tab-url';
  domain.textContent = getDomain(tab.url); item.appendChild(domain);
  return item;
}

function makeCard(label, dotColor, tabs, showGroup) {
  const card = document.createElement('div'); card.className = 'device-card';
  const header = document.createElement('div'); header.className = 'device-header';

  const nameSpan = document.createElement('span'); nameSpan.className = 'device-name';
  const dot = document.createElement('span'); dot.className = 'dot';
  dot.style.background = dotColor || 'var(--accent2)';
  const nameText = document.createElement('span'); nameText.className = 'name-text';
  nameText.textContent = label;
  nameSpan.appendChild(dot); nameSpan.appendChild(nameText);

  const meta = document.createElement('span'); meta.className = 'device-meta';
  const badge = document.createElement('span'); badge.className = 'tab-count';
  badge.textContent = tabCount(tabs.length);
  const chev = document.createElement('span'); chev.className = 'chevron';
  chev.textContent = '›';
  meta.appendChild(badge); meta.appendChild(chev);

  header.appendChild(nameSpan); header.appendChild(meta);
  header.addEventListener('click', () => card.classList.toggle('open'));

  const tabList = document.createElement('div'); tabList.className = 'tab-list';
  let lastGroup;
  tabs.forEach(tab => {
    if (showGroup && tab.group_name !== lastGroup && lastGroup !== undefined) {
      const sep = document.createElement('div'); sep.className = 'group-sep';
      tabList.appendChild(sep);
    }
    lastGroup = tab.group_name;
    tabList.appendChild(makeTabItem(tab, showGroup));
  });

  card.appendChild(header); card.appendChild(tabList);
  return card;
}

// Make a 3-button export grid and return { section, jsonBtn, csvBtn, odsBtn }
function makeExportSection(labelText, deviceNameText) {
  const section = document.createElement('div'); section.className = 'section';
  const labelEl = document.createElement('div'); labelEl.className = 'section-label';
  labelEl.textContent = labelText;
  if (deviceNameText) {
    const nameEl = document.createElement('span'); nameEl.className = 'device-name-label';
    nameEl.textContent = deviceNameText; labelEl.appendChild(nameEl);
  }
  section.appendChild(labelEl);

  const grid = document.createElement('div'); grid.className = 'btn-grid';

  function makeBtn(cls, icon, type, sublabel) {
    const btn = document.createElement('button');
    btn.className = `btn ${cls}`; btn.disabled = true;
    const ic = document.createElement('span'); ic.className = 'icon'; ic.textContent = icon;
    const ty = document.createElement('span'); ty.className = 'type'; ty.textContent = type;
    const lb = document.createElement('span'); lb.className = 'label'; lb.textContent = sublabel;
    btn.appendChild(ic); btn.appendChild(ty); btn.appendChild(lb);
    grid.appendChild(btn);
    return btn;
  }

  const jsonBtn = makeBtn('json', '{ }', 'JSON', '—');
  const csvBtn  = makeBtn('csv',  '⊞',  'CSV',  '—');
  const odsBtn  = makeBtn('ods',  '🔗', 'ODS',  'links');
  section.appendChild(grid);
  return { section, jsonBtn, csvBtn, odsBtn };
}

// ── Render ─────────────────────────────────────────────────────────────────

let _localWindows  = [];
let _remoteDevices = [];
let _localReady    = false;
let _remoteReady   = false;

function renderLocalPreview(windows) {
  const list = document.getElementById('local-preview');
  list.textContent = '';
  windows.forEach(w =>
    list.appendChild(makeCard(`Window ${w.window_number}`, 'var(--accent)', w.tabs, true))
  );
}

function renderRemoteSections(devices) {
  const container = document.getElementById('remote-sections');
  container.textContent = '';

  if (!devices || devices.length === 0) {
    const sec = document.createElement('div'); sec.className = 'section';
    showStateMsg(sec, ['No synced devices found.', 'Enable sync in settings.']);
    container.appendChild(sec);
    return;
  }

  devices.forEach((device, di) => {
    const name    = device.deviceName || 'Unknown device';
    const n       = countDeviceTabs(device);
    const allTabs = (device.sessions || [])
      .flatMap(s => (s.window?.tabs || []).slice().sort((a, b) => a.index - b.index));

    const { section, jsonBtn, csvBtn, odsBtn } = makeExportSection('Synced —', name);
    const summary = tabCount(n);
    jsonBtn.querySelector('.label').textContent = summary;
    csvBtn.querySelector('.label').textContent  = summary;
    jsonBtn.disabled = csvBtn.disabled = odsBtn.disabled = false;

    // Tab preview card inside the section
    const card = makeCard(name, null, allTabs, false);
    section.appendChild(card);
    container.appendChild(section);

    // Per-device export handlers
    jsonBtn.addEventListener('click', () => {
      download(`device-${di+1}-tabs-${timestamp()}.json`,
        JSON.stringify(deviceToJson(device), null, 2), 'application/json');
      showStatus(`Exported ${summary} from ${name} as JSON`);
    });
    csvBtn.addEventListener('click', () => {
      const header = toCsvRow(['Device','Session','Session Time','Index','Title','URL']);
      const rows   = [header, ...deviceToCsvRows(device)];
      download(`device-${di+1}-tabs-${timestamp()}.csv`, rows.join('\r\n'), 'text/csv');
      showStatus(`Exported ${summary} from ${name} as CSV`);
    });
    odsBtn.addEventListener('click', async () => {
      const sheets = [{
        name: name.slice(0, 31),
        headers: ['Device','Session','Session Time','Index','Title','URL'],
        rows: deviceToOdsRows(device),
      }];
      const bytes = await buildOds(sheets);
      download(`device-${di+1}-tabs-${timestamp()}.ods`, bytes,
        'application/vnd.oasis.opendocument.spreadsheet');
      showStatus(`Exported ${summary} from ${name} as ODS`);
    });
  });
}

function maybeEnableAll() {
  if (!_localReady || !_remoteReady) return;
  const localTotal  = _localWindows.reduce((n, w) => n + w.tabs.length, 0);
  const remoteTotal = _remoteDevices.reduce((n, d) => n + countDeviceTabs(d), 0);
  const grand = localTotal + remoteTotal;
  const summary = tabCount(grand);
  document.querySelector('#allJson .label').textContent = summary;
  document.querySelector('#allCsv  .label').textContent = summary;
  document.getElementById('allJson').disabled = false;
  document.getElementById('allCsv').disabled  = false;
  document.getElementById('allOds').disabled  = false;
}

// ── Init ───────────────────────────────────────────────────────────────────

showSpinner('local-preview', 'Reading local tabs…');
showSpinner('remote-sections', 'Loading synced devices…');

requestAnimationFrame(() => requestAnimationFrame(() => {

  fetchLocalTabsStructured().then(windows => {
    _localWindows = windows;
    _localReady = true;
    const n = windows.reduce((n, w) => n + w.tabs.length, 0);
    const summary = tabCount(n);
    document.querySelector('#localJson .label').textContent = summary;
    document.querySelector('#localCsv  .label').textContent = summary;
    document.getElementById('localJson').disabled = false;
    document.getElementById('localCsv').disabled  = false;
    document.getElementById('localOds').disabled  = false;
    renderLocalPreview(windows);
    maybeEnableAll();
  });

  chrome.sessions.getDevices({}, devices => {
    _remoteDevices = devices || [];
    _remoteReady = true;
    renderRemoteSections(_remoteDevices);
    maybeEnableAll();
  });

}));

// ── Static button handlers ─────────────────────────────────────────────────

document.getElementById('localJson').addEventListener('click', () => {
  const n = _localWindows.reduce((n, w) => n + w.tabs.length, 0);
  download(`local-tabs-${timestamp()}.json`,
    JSON.stringify(localToJson(_localWindows), null, 2), 'application/json');
  showStatus(`Exported ${tabCount(n)} (local) as JSON`);
});

document.getElementById('localCsv').addEventListener('click', () => {
  const n = _localWindows.reduce((n, w) => n + w.tabs.length, 0);
  download(`local-tabs-${timestamp()}.csv`,
    localToCsvRows(_localWindows).join('\r\n'), 'text/csv');
  showStatus(`Exported ${tabCount(n)} (local) as CSV`);
});

document.getElementById('localOds').addEventListener('click', async () => {
  const n = _localWindows.reduce((n, w) => n + w.tabs.length, 0);
  const sheets = [{
    name: 'Local Tabs',
    headers: ['Source','Window','Index','Group Name','Group Color','Title','URL'],
    rows: localToOdsRows(_localWindows),
  }];
  const bytes = await buildOds(sheets);
  download(`local-tabs-${timestamp()}.ods`, bytes,
    'application/vnd.oasis.opendocument.spreadsheet');
  showStatus(`Exported ${tabCount(n)} (local) as ODS`);
});

document.getElementById('allJson').addEventListener('click', () => {
  const data = allToJson(_localWindows, _remoteDevices);
  download(`all-tabs-${timestamp()}.json`, JSON.stringify(data, null, 2), 'application/json');
  showStatus('Exported all tabs as JSON');
});

document.getElementById('allCsv').addEventListener('click', () => {
  download(`all-tabs-${timestamp()}.csv`, allToCsv(_localWindows, _remoteDevices), 'text/csv');
  showStatus('Exported all tabs as CSV');
});

document.getElementById('allOds').addEventListener('click', async () => {
  const bytes = await allToOds(_localWindows, _remoteDevices);
  download(`all-tabs-${timestamp()}.ods`, bytes,
    'application/vnd.oasis.opendocument.spreadsheet');
  showStatus('Exported all tabs as ODS');
});
