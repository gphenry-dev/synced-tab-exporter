# Privacy Policy — Synced Tab Exporter

**Last updated:** May 2026

## Summary

Synced Tab Exporter does not collect, transmit, store, or share any user data. Ever.

## What the extension does

- Reads the list of tabs open in your current browser window using the `chrome.tabs` API
- Reads synced tab data from remote devices using the `chrome.sessions` API (data sourced from your browser's own sync mechanism)
- Generates a JSON or CSV file and saves it directly to your computer via a browser download

## What the extension does NOT do

- Does not send any data to any server (there is no server)
- Does not store any data between sessions
- Does not use analytics, crash reporting, or telemetry of any kind
- Does not use cookies or local storage
- Does not require an account or login

## Permissions used

| Permission | Why it's needed |
|---|---|
| `tabs` | To read the URLs and titles of tabs open in your current browser |
| `sessions` | To read tabs from your synced remote devices (via your browser's built-in sync) |

Both permissions are read-only. No modifications are made to your tabs or sessions.

## Data flow

All processing happens entirely within your browser. The exported file is written directly to your local filesystem via the browser's native download API. No network requests are made by this extension.

## Contact

If you have questions, open an issue on the GitHub repository.
