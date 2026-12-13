/** First Windows signing-bridge release (PR #63803); earlier installs only trust SignPath and read latest*.yml. */
export const WINDOWS_SIGNING_BRIDGE_FLOOR = '1.4.307'

/** Master switch for the one-hop pre-bridge → bridge → Azure finishing screen. */
export const WINDOWS_BRIDGE_ONEHOP_ENABLED = true

/** Runtime override: '0'/'false' disables, '1'/'true' enables (for dark testing or emergency kill-switch). */
export const WINDOWS_BRIDGE_ONEHOP_ENV = 'ORCA_WINDOWS_BRIDGE_ONEHOP'

/** Max startup attempts per bridge version before permanently failing open to normal startup. */
export const WINDOWS_BRIDGE_ONEHOP_MAX_ATTEMPTS = 1

/** Total wall-clock budget for check + download before failing open to the normal main app. */
export const WINDOWS_BRIDGE_ONEHOP_TIMEOUT_MS = 120_000

/** Show the finishing window during check only if checking exceeds this delay (avoids flashing when up-to-date/offline). */
export const WINDOWS_BRIDGE_ONEHOP_CHECK_WINDOW_DELAY_MS = 1_500

/** Maximum wait for Electron `before-quit` after invoking `quitAndInstall(true, true)` before failing open. */
export const WINDOWS_BRIDGE_ONEHOP_INSTALL_HANDOFF_TIMEOUT_MS = 3_000

/** Written by NSIS customInstall on `--updated` installs with the replaced DisplayVersion (config/nsis/orca-installer-hooks.nsh). */
export const WINDOWS_UPDATE_ORIGIN_FILENAME = 'windows-update-origin.txt'

/** Persisted loop-guard record in canonical userData. */
export const WINDOWS_BRIDGE_ONEHOP_STATE_FILENAME = 'windows-bridge-onehop-state.json'

export function isWindowsBridgeOneHopEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env,
  defaultEnabled: boolean = WINDOWS_BRIDGE_ONEHOP_ENABLED
): boolean {
  const raw = env[WINDOWS_BRIDGE_ONEHOP_ENV]?.trim().toLowerCase()
  if (raw === '0' || raw === 'false') {
    return false
  }
  if (raw === '1' || raw === 'true') {
    return true
  }
  return defaultEnabled
}
