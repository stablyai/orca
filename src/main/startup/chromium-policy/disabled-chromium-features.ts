// Avoid Electron imports so real-runtime probes can reuse the shipped feature list.
export const DISABLED_CHROMIUM_FEATURES = [
  // Clamping hidden-page timers to once a minute delays agent notifications.
  'IntensiveWakeUpThrottling',
  'FedCm',
  // Electron has no DirectSocketsDelegate; exposed constructors kill guest renderers via ReportBadMessage instead of connecting.
  'DirectSockets',
  'DirectSocketsInSharedWorkers',
  'DirectSocketsInServiceWorkers'
] as const
