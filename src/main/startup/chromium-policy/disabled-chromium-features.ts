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

// Chromium drops background pages into Windows EcoQoS (P-cores to E-cores, 4-7x slower agent/CLI work).
const WINDOWS_DISABLED_CHROMIUM_FEATURES = ['UseEcoQoSForBackgroundProcess'] as const

export function disabledChromiumFeatures(
  coreInBackend: boolean,
  platform: NodeJS.Platform = process.platform
): readonly string[] {
  return [
    ...DISABLED_CHROMIUM_FEATURES,
    ...(coreInBackend ? BACKEND_CORE_DISABLED_CHROMIUM_FEATURES : []),
    ...(platform === 'win32' ? WINDOWS_DISABLED_CHROMIUM_FEATURES : [])
  ]
}

/** Merge a user or launcher `--disable-features` value without dropping its entries. */
export function mergeDisabledChromiumFeatures(
  existing: string,
  features: readonly string[]
): string[] {
  const extra = existing
    .split(',')
    .map((feature) => feature.trim())
    .filter(Boolean)
  return [...new Set([...features, ...extra])]
}
