export const FORKED_ENTRY_NAMES = [
  'backend-entry',
  'browser-extension-native-host-supervisor-entry',
  'daemon-entry',
  'daemon-relay-entry',
  'parcel-watcher-process-entry',
  // Utility process on desktop, forked child in orcad.
  'stt-worker',
  'utility-worker-host-entry',
  'session-scanner-service-entry',
  'computer-sidecar',
  'wsl-transcript-fs-process-entry',
  'orcad/orcad-local-serve-selection-entry',
  // ELECTRON_RUN_AS_NODE plugin worker host; it now bundles sucrase for TypeScript workers.
  'plugin-host-entry'
] as const
