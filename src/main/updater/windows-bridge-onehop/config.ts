// COMPAT(win-onehop-bridge): remove once SignPath->Azure switch completes and bridge release B is retired.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AutomaticUpdateMode } from '../../../shared/updater/automatic-update-mode'
import { UPDATER_IN_BUILD } from '#shared/updater/updater-build-switch'
import { errorMessage } from '../../../shared/errors/error-message'
import type { ElectronAutoUpdater } from '../electron-updater-loader'
import type { ResolvedDefaultReleaseFeed } from '../releases/resolve-default-release-feed'
import { compareVersions, isValidVersion } from '../releases/updater-fallback'
import type { TeamUpdatePolicy } from '../releases/updater-release-policy'
import type { FinishingUpdateWindowHandle } from './finishing-window'
import type {
  DefaultOneHopCancellationToken,
  OneHopAutoUpdater,
  OneHopProxyLoginListener,
  WindowsBridgeOneHopState
} from './trigger'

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

/** Give up on download if no progress bytes arrive for this long (stall / no-progress timeout). */
export const WINDOWS_BRIDGE_ONEHOP_DOWNLOAD_STALL_TIMEOUT_MS = 30_000

/** Cap for post-download hash + Authenticode verification once all bytes have transferred. */
export const WINDOWS_BRIDGE_ONEHOP_VERIFY_TIMEOUT_MS = 2 * 60_000

/** Hard overall ceiling for download + signature verification even if bytes keep trickling in. */
export const WINDOWS_BRIDGE_ONEHOP_DOWNLOAD_MAX_DURATION_MS = 10 * 60_000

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
  if (!UPDATER_IN_BUILD) {
    return false
  }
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
  return errorMessage(error).slice(0, 200)
}

export type DownloadProgressTransition = 'unchanged' | 'progressed' | 'complete'

export function createDownloadProgressTracker(): (progress: {
  percent: number
  total?: number
  transferred?: number
}) => DownloadProgressTransition {
  let lastTransferred: number | null = null
  let lastPercent: number | null = null
  return (progress) => {
    const hasKnownTotal =
      typeof progress.total === 'number' && Number.isFinite(progress.total) && progress.total > 0
    const hasTransferred =
      typeof progress.transferred === 'number' && Number.isFinite(progress.transferred)
    // Only mark complete when total > 0 and transferred >= total; electron-updater's differential
    // _flush() emits { total: 0, transferred: 0, percent: 100 } before falling back to full download.
    const isComplete =
      hasKnownTotal && hasTransferred && (progress.transferred ?? 0) >= (progress.total ?? 0)

    let changed = false
    if (hasTransferred) {
      const transferred = progress.transferred ?? 0
      if (transferred !== lastTransferred && (transferred > 0 || lastTransferred !== null)) {
        lastTransferred = transferred
        changed = true
      }
    } else if (Number.isFinite(progress.percent) && progress.percent !== lastPercent) {
      lastPercent = progress.percent
      changed = true
    }

    if (isComplete) {
      return 'complete'
    }
    return changed ? 'progressed' : 'unchanged'
  }
}

export type OneHopRunnerDeps<
  TToken extends { cancel: () => void } = DefaultOneHopCancellationToken
> = {
  arch: string
  isOrcadSidecar: boolean
  currentVersion: string
  originVersion: string | null
  teamPolicy?: TeamUpdatePolicy
  automaticUpdateMode: AutomaticUpdateMode
  readState: () => WindowsBridgeOneHopState | null | Promise<WindowsBridgeOneHopState | null>
  writeState: (state: WindowsBridgeOneHopState) => boolean | Promise<boolean>
  prepareProxy: () => Promise<void>
  resolveFeed: (signal: AbortSignal) => Promise<ResolvedDefaultReleaseFeed>
  prepareUpdaterProxy: () => Promise<boolean>
  loadAutoUpdater: () => OneHopAutoUpdater<TToken>
  createUpdaterLogger: () => ElectronAutoUpdater['logger']
  resolveInstallDirectory: () => string | undefined
  createFinishingWindow: () => FinishingUpdateWindowHandle
  setStartupUpdateInstallInProgress: (active: boolean) => void
  armExitWatchdog: () => void
  disarmExitWatchdog: () => void
  subscribeBeforeQuit: (listener: () => void) => () => void
  onProxyLogin?: OneHopProxyLoginListener
  recordLifecycle?: (
    event: string,
    data?: Record<string, string | number | boolean | null>,
    options?: { level?: 'info' | 'warn' | 'error'; message?: string }
  ) => void
  checkTimeoutMs?: number
  downloadStallTimeoutMs?: number
  verifyTimeoutMs?: number
  downloadMaxDurationMs?: number
  checkWindowDelayMs?: number
  installHandoffTimeoutMs?: number
}
