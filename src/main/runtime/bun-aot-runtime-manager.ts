import { access, rm } from 'node:fs/promises'
import process from 'node:process'
import {
  getInstalledBunAotRuntimePath,
  ORCA_DISABLE_BUN_AOT_RUNTIME_ENV,
  resolveDesktopBunAotRuntimePath,
  setInstalledBunAotRuntimePath
} from '../../shared/runtime/desktop-bun-aot-runtime'
import {
  isSameBunAotRuntimeStatus,
  type BunAotRuntimeStatus
} from '../../shared/runtime/bun-aot-runtime-contract'
import { track } from '../telemetry/client'
import {
  bunAotRuntimeDownloadUrl,
  bunAotRuntimeInstallPath,
  downloadAndVerifyBunAotBinary,
  resolveBunAotTarget,
  sanitizeBunAotTelemetryErrorCode
} from './bun-aot-runtime-download'

export { bunAotRuntimeDownloadUrl, bunAotRuntimeInstallPath }

export const BUN_AOT_STALL_TIMEOUT_MS = 15_000
const PROGRESS_BROADCAST_INTERVAL_MS = 100
const NOT_INSTALLED_RESET = {
  state: 'not-installed' as const,
  downloadedBytes: 0,
  totalBytes: null,
  error: null,
  stalledSeconds: 0
}

function fileExists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false
  )
}

function trackLifecycle(
  action:
    | 'download_started'
    | 'download_stalled'
    | 'download_cancelled'
    | 'download_failed'
    | 'download_succeeded'
    | 'removed'
    | 'boot_active'
    | 'boot_fallback',
  extra: { duration_ms?: number; bytes?: number; error_code?: string } = {}
): void {
  const target = resolveBunAotTarget()
  if (target) {
    track('bun_aot_runtime_lifecycle', {
      action,
      platform: target.platform,
      arch: target.arch,
      ...extra
    })
  }
}

export function trackBunAotRuntimeBootOutcome(binaryPresent: boolean): void {
  trackLifecycle(
    binaryPresent ? 'boot_active' : 'boot_fallback',
    binaryPresent ? undefined : { error_code: 'binary_missing' }
  )
}

export async function initializeInstalledBunAotRuntime(options: {
  enabled: boolean
  userDataPath: string
  appVersion: string
  trackBoot?: boolean
}): Promise<boolean> {
  if (
    !options.enabled ||
    process.env[ORCA_DISABLE_BUN_AOT_RUNTIME_ENV] === '1' ||
    !resolveBunAotTarget()
  ) {
    setInstalledBunAotRuntimePath(null)
    return false
  }
  const installPath = bunAotRuntimeInstallPath(options.userDataPath, options.appVersion)
  const present = await fileExists(installPath)
  setInstalledBunAotRuntimePath(present ? installPath : null)
  if (options.trackBoot !== false) {
    trackBunAotRuntimeBootOutcome(present)
  }
  return present
}

export class BunAotRuntimeManager {
  private readonly listeners = new Set<(status: BunAotRuntimeStatus) => void>()
  private abortController: AbortController | null = null
  private current: BunAotRuntimeStatus
  private lastPublished: BunAotRuntimeStatus

  constructor(
    private readonly userDataPath: string,
    private readonly appVersion: string
  ) {
    const supported = resolveBunAotTarget() !== null
    const installPath = bunAotRuntimeInstallPath(userDataPath, appVersion)
    const installedPath = getInstalledBunAotRuntimePath()
    const state = !supported
      ? 'unsupported'
      : installedPath === installPath
        ? 'ready'
        : 'not-installed'
    this.current = {
      ...NOT_INSTALLED_RESET,
      state,
      activeInSession: resolveDesktopBunAotRuntimePath() !== null,
      supported,
      binaryPath: state === 'ready' ? installedPath : null
    }
    this.lastPublished = this.current
  }

  subscribe(listener: (status: BunAotRuntimeStatus) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private nextStatus(next: Partial<BunAotRuntimeStatus>): BunAotRuntimeStatus {
    return {
      ...this.current,
      ...next,
      activeInSession: resolveDesktopBunAotRuntimePath() !== null
    }
  }

  private publish(next: Partial<BunAotRuntimeStatus>): BunAotRuntimeStatus {
    const updated = this.nextStatus(next)
    this.current = updated
    if (isSameBunAotRuntimeStatus(this.lastPublished, updated)) {
      return this.current
    }
    this.lastPublished = updated
    for (const listener of this.listeners) {
      listener(this.current)
    }
    return this.current
  }

  async getStatus(): Promise<BunAotRuntimeStatus> {
    if (
      !this.current.supported ||
      this.current.state === 'downloading' ||
      this.current.state === 'stalled' ||
      this.current.state === 'verifying'
    ) {
      return this.current
    }
    const installPath = bunAotRuntimeInstallPath(this.userDataPath, this.appVersion)
    const exists = await fileExists(installPath)
    // Why not publish: a read-only status check must not broadcast progress or rewrite the CLI marker.
    const updated = this.nextStatus({
      state: exists ? 'ready' : 'not-installed',
      binaryPath: exists ? installPath : null,
      error: null,
      stalledSeconds: 0
    })
    if (!isSameBunAotRuntimeStatus(this.current, updated)) {
      this.current = updated
    }
    return this.current
  }

  async install(): Promise<BunAotRuntimeStatus> {
    const target = resolveBunAotTarget()
    if (!target) {
      return this.publish({ state: 'unsupported', error: 'Unsupported platform or architecture.' })
    }
    if (this.current.state === 'downloading' || this.current.state === 'verifying') {
      return this.current
    }
    if (this.current.state === 'stalled') {
      const stalledController = this.abortController
      this.abortController = null
      stalledController?.abort()
    }
    const installPath = bunAotRuntimeInstallPath(this.userDataPath, this.appVersion)
    if (await fileExists(installPath)) {
      return this.publish({ state: 'ready', binaryPath: installPath, error: null })
    }

    const url = bunAotRuntimeDownloadUrl(this.appVersion, target.platform, target.arch)
    const controller = new AbortController()
    this.abortController = controller
    const isCurrentAttempt = (): boolean => this.abortController === controller
    const startedAt = Date.now()
    let lastProgressBroadcastAt = 0
    let stallTimer: ReturnType<typeof setTimeout> | null = null
    let stallTracked = false

    const clearStallTimer = (): void => {
      if (stallTimer !== null) {
        clearTimeout(stallTimer)
        stallTimer = null
      }
    }
    const armStallTimer = (): void => {
      clearStallTimer()
      stallTimer = setTimeout(() => {
        if (!isCurrentAttempt()) {
          return
        }
        if (!stallTracked) {
          stallTracked = true
          trackLifecycle('download_stalled', {
            duration_ms: Date.now() - startedAt,
            bytes: this.current.downloadedBytes
          })
        }
        this.publish({
          state: 'stalled',
          stalledSeconds: Math.round(BUN_AOT_STALL_TIMEOUT_MS / 1000)
        })
      }, BUN_AOT_STALL_TIMEOUT_MS)
    }

    trackLifecycle('download_started')
    this.publish({ ...NOT_INSTALLED_RESET, state: 'downloading', binaryPath: null })
    armStallTimer()

    try {
      const { downloadedBytes, totalBytes } = await downloadAndVerifyBunAotBinary({
        url,
        installPath,
        signal: controller.signal,
        onProgress: (bytes, total) => {
          if (!isCurrentAttempt()) {
            return
          }
          armStallTimer()
          const now = Date.now()
          if (
            bytes === 0 ||
            (total !== null && bytes >= total) ||
            now - lastProgressBroadcastAt >= PROGRESS_BROADCAST_INTERVAL_MS
          ) {
            lastProgressBroadcastAt = now
            this.publish({
              state: 'downloading',
              downloadedBytes: bytes,
              totalBytes: total,
              stalledSeconds: 0
            })
          }
        },
        onVerifying: (bytes, total) => {
          if (!isCurrentAttempt()) {
            return
          }
          clearStallTimer()
          this.publish({ state: 'verifying', downloadedBytes: bytes, totalBytes: total })
        }
      })
      if (!isCurrentAttempt()) {
        return this.current
      }
      trackLifecycle('download_succeeded', {
        duration_ms: Date.now() - startedAt,
        bytes: downloadedBytes
      })
      return this.publish({
        state: 'ready',
        downloadedBytes,
        totalBytes,
        binaryPath: installPath,
        error: null,
        stalledSeconds: 0
      })
    } catch (error: unknown) {
      if (!isCurrentAttempt()) {
        return this.current
      }
      if (controller.signal.aborted) {
        trackLifecycle('download_cancelled', {
          duration_ms: Date.now() - startedAt,
          bytes: this.current.downloadedBytes
        })
        return this.publish({ ...NOT_INSTALLED_RESET, binaryPath: null })
      }
      const message = error instanceof Error ? error.message : String(error)
      trackLifecycle('download_failed', {
        duration_ms: Date.now() - startedAt,
        bytes: this.current.downloadedBytes,
        error_code: sanitizeBunAotTelemetryErrorCode(error)
      })
      return this.publish({ state: 'error', error: message, stalledSeconds: 0 })
    } finally {
      clearStallTimer()
      if (this.abortController === controller) {
        this.abortController = null
      }
    }
  }

  cancel(): BunAotRuntimeStatus {
    this.abortController?.abort()
    return this.publish(NOT_INSTALLED_RESET)
  }

  async remove(): Promise<BunAotRuntimeStatus> {
    this.cancel()
    const installPath = bunAotRuntimeInstallPath(this.userDataPath, this.appVersion)
    await rm(installPath, { force: true }).catch(() => {})
    setInstalledBunAotRuntimePath(null)
    trackLifecycle('removed')
    return this.publish({ ...NOT_INSTALLED_RESET, binaryPath: null })
  }
}
