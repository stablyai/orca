// Avoid Electron imports so real-runtime probes can reuse the shipped feature list.
export const DISABLED_CHROMIUM_FEATURES = [
  'FedCm',
  // Electron has no DirectSocketsDelegate; exposed constructors kill guest renderers via ReportBadMessage instead of connecting.
  'DirectSockets',
  'DirectSocketsInSharedWorkers',
  'DirectSocketsInServiceWorkers',
  // Avoid spawning an idle spare renderer process and retaining detached webview heaps in BFCache.
  'SpareRendererForSitePerProcess',
  'BackForwardCache',
  // Disable unused Chrome browser services that allocate background state in Main/GPU/Utility processes.
  'MediaRouter',
  'OptimizationHints',
  'Translate',
  'AutofillServerCommunication',
  'HardwareMediaKeyHandling',
  'GlobalMediaControls'
] as const
