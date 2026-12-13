// COMPAT(win-onehop-bridge): remove once SignPath->Azure switch completes and bridge release B is retired.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { compareVersions, isValidVersion } from '../releases/updater-fallback'

/** First Windows signing-bridge release (PR #63803); earlier installs only trust SignPath and read latest*.yml. */
export const WINDOWS_SIGNING_BRIDGE_FLOOR = '1.4.307'

/** Master switch for the one-hop pre-bridge → bridge → Azure finishing screen. */
export const WINDOWS_BRIDGE_ONEHOP_ENABLED = true

/** Runtime override: '0'/'false' disables, '1'/'true' enables (for dark testing or emergency kill-switch). */
export const WINDOWS_BRIDGE_ONEHOP_ENV = 'ORCA_WINDOWS_BRIDGE_ONEHOP'

/** Max startup attempts per bridge version before permanently failing open to normal startup. */
export const WINDOWS_BRIDGE_ONEHOP_MAX_ATTEMPTS = 1

/** Cap for proxy prep + release feed + checkForUpdates so hung networks fail open quickly. */
export const WINDOWS_BRIDGE_ONEHOP_CHECK_TIMEOUT_MS = 15_000

/** Cap for downloading and verifying the newer installer before failing open to the bridge app. */
export const WINDOWS_BRIDGE_ONEHOP_DOWNLOAD_TIMEOUT_MS = 120_000

/** Show the finishing window during check only if checking exceeds this delay (avoids flashing when up-to-date/offline). */
export const WINDOWS_BRIDGE_ONEHOP_CHECK_WINDOW_DELAY_MS = 1_500

/** Maximum wait for Electron `before-quit` after invoking `quitAndInstall(false, true)` before failing open. */
export const WINDOWS_BRIDGE_ONEHOP_INSTALL_HANDOFF_TIMEOUT_MS = 3_000

/** Written by NSIS customInstall on `--updated` installs with the replaced DisplayVersion (config/nsis/orca-installer-hooks.nsh). */
export const WINDOWS_UPDATE_ORIGIN_FILENAME = 'windows-update-origin.txt'

/** Persisted loop-guard record in canonical userData. */
export const WINDOWS_BRIDGE_ONEHOP_STATE_FILENAME = 'windows-bridge-onehop-state.json'

const MAX_ORIGIN_FILE_BYTES = 128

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

export async function readWindowsUpdateOrigin(resourcesPath: string): Promise<string | null> {
  if (!resourcesPath) {
    return null
  }
  try {
    const raw = await readFile(join(resourcesPath, WINDOWS_UPDATE_ORIGIN_FILENAME), 'utf8')
    if (Buffer.byteLength(raw, 'utf8') > MAX_ORIGIN_FILE_BYTES) {
      return null
    }
    const trimmed = raw.trim()
    return isValidVersion(trimmed) ? trimmed : null
  } catch {
    return null
  }
}

/** Cheap pre-gate: returns the origin version only when it exists and is strictly below the bridge floor. */
export async function readPreBridgeUpdateOrigin(resourcesPath: string): Promise<string | null> {
  const origin = await readWindowsUpdateOrigin(resourcesPath)
  return origin && compareVersions(origin, WINDOWS_SIGNING_BRIDGE_FLOOR) < 0 ? origin : null
}

export function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(new Error('Aborted'))
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new Error('Aborted'))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

export function errorDetail(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 200)
}
