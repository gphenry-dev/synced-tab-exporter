// ── ODS Generator ─────────────────────────────────────────────────────────────
// Produces a valid .ods (OpenDocument Spreadsheet) file with clickable URL
// hyperlinks, entirely in the browser — no external libraries needed.
//
// ODS is a ZIP archive containing XML files. We build the ZIP using the
// browser's native DeflateRaw CompressionStream and the standard ZIP format.

// ── ZIP builder ───────────────────────────────────────────────────────────────

// CRC-32 table
const CRC32_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c;
  }
  return t;
})();

function crc32(bytes) {
  let crc = 0xFFFFFFFF;
  for (const b of bytes) crc = CRC32_TABLE[(crc ^ b) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function u16le(n) { return [(n & 0xFF), (n >>> 8) & 0xFF]; }
function u32le(n) { return [(n & 0xFF), (n >>> 8) & 0xFF, (n >>> 16) & 0xFF, (n >>> 24) & 0xFF]; }

async function deflateBytes(data) {
  // Use DeflateRaw (no zlib wrapper) as required by ZIP
  const cs = new CompressionStream('deflate-raw');
  const writer = cs.writable.getWriter();
  writer.write(data);
  writer.close();
  const chunks = [];
  const reader = cs.readable.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) { out.set(c, offset); offset += c.length; }
  return out;
}

const ENC = new TextEncoder();

async function buildZip(files) {
  // files: Array of { name: string, data: string | Uint8Array, store?: bool }
  const localHeaders = [];
  const centralDirs  = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = ENC.encode(file.name);
    const raw = typeof file.data === 'string' ? ENC.encode(file.data) : file.data;
    const crc = crc32(raw);

    let compressed, method;
    if (file.store) {
      compressed = raw;
      method = 0; // STORE
    } else {
      compressed = await deflateBytes(raw);
      // If deflate made it bigger, store instead
      if (compressed.length >= raw.length) { compressed = raw; method = 0; }
      else method = 8; // DEFLATE
    }

    // Local file header
    const lh = new Uint8Array([
      0x50,0x4B,0x03,0x04,      // signature
      0x14,0x00,                  // version needed: 2.0
      0x00,0x00,                  // flags
      ...u16le(method),
      0x00,0x00,0x00,0x00,        // mod time/date (zero)
      ...u32le(crc),
      ...u32le(compressed.length),
      ...u32le(raw.length),
      ...u16le(nameBytes.length),
      0x00,0x00,                  // extra field length
      ...nameBytes,
    ]);

    localHeaders.push(lh, compressed);

    // Central directory record
    centralDirs.push(new Uint8Array([
      0x50,0x4B,0x01,0x02,        // signature
      0x3F,0x00,                  // version made by: Unix / 6.3
      0x14,0x00,                  // version needed
      0x00,0x00,                  // flags
      ...u16le(method),
      0x00,0x00,0x00,0x00,        // mod time/date
      ...u32le(crc),
      ...u32le(compressed.length),
      ...u32le(raw.length),
      ...u16le(nameBytes.length),
      0x00,0x00,                  // extra length
      0x00,0x00,                  // comment length
      0x00,0x00,                  // disk start
      0x00,0x00,                  // int attrs
      0x00,0x00,0xA4,0x81,        // ext attrs: regular file 0644
      ...u32le(offset),
      ...nameBytes,
    ]));

    offset += lh.length + compressed.length;
  }

  const cdSize   = centralDirs.reduce((n, c) => n + c.length, 0);
  const eocd = new Uint8Array([
    0x50,0x4B,0x05,0x06,          // end of central dir signature
    0x00,0x00,                    // disk number
    0x00,0x00,                    // disk with start of CD
    ...u16le(files.length),
    ...u16le(files.length),
    ...u32le(cdSize),
    ...u32le(offset),
    0x00,0x00,                    // comment length
  ]);

  const parts = [...localHeaders, ...centralDirs, eocd];
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) { out.set(p, pos); pos += p.length; }
  return out;
}

// ── XML helpers ───────────────────────────────────────────────────────────────

function xmlEsc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// ── ODS document builder ──────────────────────────────────────────────────────

// Each sheet: { name, headers: string[], rows: Array<Array<{text, url?}>> }
async function buildOds(sheets) {

  // ── mimetype (must be STORE, first file, no compression) ──────────────────
  const mimetype = { name: 'mimetype', data: 'application/vnd.oasis.opendocument.spreadsheet', store: true };

  // ── META-INF/manifest.xml ─────────────────────────────────────────────────
  const manifest = `<?xml version="1.0" encoding="UTF-8"?>
<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2">
  <manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.spreadsheet"/>
  <manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>
  <manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/>
</manifest:manifest>`;

  // ── styles.xml — define url-style (blue underline) and header-style ───────
  const styles = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-styles
  xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
  xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"
  xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"
  office:version="1.2">
  <office:styles>
    <style:style style:name="url-style" style:family="text">
      <style:text-properties fo:color="#1155CC" style:text-underline-style="solid"
        style:text-underline-width="auto" style:text-underline-color="font-color"/>
    </style:style>
  </office:styles>
</office:document-styles>`;

  // ── content.xml ───────────────────────────────────────────────────────────
  let sheetsXml = '';
  for (const sheet of sheets) {
    let rowsXml = '';

    // Header row
    if (sheet.headers && sheet.headers.length) {
      const cells = sheet.headers.map(h =>
        `<table:table-cell office:value-type="string" calcext:value-type="string">` +
        `<text:p><text:span text:style-name="header-bold">${xmlEsc(h)}</text:span></text:p>` +
        `</table:table-cell>`
      ).join('');
      rowsXml += `<table:table-row>${cells}</table:table-row>\n`;
    }

    // Data rows
    for (const row of sheet.rows) {
      const cells = row.map(cell => {
        if (cell.url) {
          // Clickable hyperlink cell
          return `<table:table-cell office:value-type="string" calcext:value-type="string">` +
            `<text:p><text:a xlink:type="simple" xlink:href="${xmlEsc(cell.url)}" ` +
            `text:style-name="url-style">${xmlEsc(cell.text)}</text:a></text:p>` +
            `</table:table-cell>`;
        } else {
          return `<table:table-cell office:value-type="string" calcext:value-type="string">` +
            `<text:p>${xmlEsc(cell.text ?? '')}</text:p>` +
            `</table:table-cell>`;
        }
      }).join('');
      rowsXml += `<table:table-row>${cells}</table:table-row>\n`;
    }

    sheetsXml += `<table:table table:name="${xmlEsc(sheet.name)}">\n${rowsXml}</table:table>\n`;
  }

  const content = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content
  xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
  xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
  xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"
  xmlns:xlink="http://www.w3.org/1999/xlink"
  xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"
  xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"
  xmlns:calcext="urn:org:documentfoundation:names:experimental:calc:xmlns:calcext:1.0"
  office:version="1.2">
  <office:automatic-styles>
    <style:style style:name="header-bold" style:family="text">
      <style:text-properties fo:font-weight="bold"/>
    </style:style>
  </office:automatic-styles>
  <office:body>
    <office:spreadsheet>
${sheetsXml}    </office:spreadsheet>
  </office:body>
</office:document-content>`;

  return buildZip([
    mimetype,
    { name: 'META-INF/manifest.xml', data: manifest },
    { name: 'styles.xml',            data: styles   },
    { name: 'content.xml',           data: content  },
  ]);
}
