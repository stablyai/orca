const COMPAT_LAYER_ENV_KEY = '__COMPAT_LAYER'
// The Program Compatibility Assistant's Detectors* layers (e.g. DetectorsAppHealth) are applied to
// Orca.exe by Windows, never chosen by the user; a shimmed Edge relaunches and orphans its PID (#58145).
const AUTO_APPLIED_LAYER_PREFIX = 'DETECTORS'

/** Keeps layers the user chose (e.g. RunAsInvoker) and deletes the variable only when nothing is left. */
export function stripAutoAppliedWindowsCompatLayers(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): void {
  if (platform !== 'win32') {
    return
  }
  for (const key of Object.keys(env)) {
    const value = env[key]
    if (key.toUpperCase() !== COMPAT_LAYER_ENV_KEY || value === undefined) {
      continue
    }
    const kept = value
      .split(/\s+/)
      .filter((layer) => layer && !layer.toUpperCase().startsWith(AUTO_APPLIED_LAYER_PREFIX))
    if (kept.length === 0) {
      delete env[key]
    } else {
      env[key] = kept.join(' ')
    }
  }
}
