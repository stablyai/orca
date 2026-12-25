// Avoid Electron imports so real-runtime probes can reuse the shipped feature list.
const DISABLED_CHROMIUM_FEATURES = [
  // Clamping hidden-page timers to once a minute delays agent notifications.
  'IntensiveWakeUpThrottling',
  'FedCm',
  // Electron has no DirectSocketsDelegate; exposed constructors kill guest renderers via ReportBadMessage instead of connecting.
  'DirectSockets',
  'DirectSocketsInSharedWorkers',
  'DirectSocketsInServiceWorkers'
] as const

// Chromium holds port messages after a key press until the next frame, and backend terminal output arrives on a port.
const BACKEND_CORE_DISABLED_CHROMIUM_FEATURES = ['DeferRendererTasksAfterInput'] as const

export function disabledChromiumFeatures(coreInBackend: boolean): readonly string[] {
  return coreInBackend
    ? [...DISABLED_CHROMIUM_FEATURES, ...BACKEND_CORE_DISABLED_CHROMIUM_FEATURES]
    : DISABLED_CHROMIUM_FEATURES
}
