import { rm } from 'node:fs/promises'
import {
  getInstalledBunAotRuntimePath,
  resolveDesktopBunAotRuntimePath,
  setInstalledBunAotRuntimePath
} from '#shared/runtime/desktop-bun-aot-runtime'
import {
  isSameBunAotRuntimeStatus,
  type BunAotRuntimeStatus
} from '#shared/runtime/bun-aot-runtime-contract'
import {
  clearBunAotDisabledAfterFailureMarker,
  runManagedBunAotDownload,
  trackBunAotLifecycle
} from './bun-aot-runtime-boot'
import {
  bunAotRuntimeBundledPath,
  bunAotRuntimeDownloadUrl,
  bunAotRuntimeInstallPath,
  canDownloadBunAotRuntime,
  resolveAvailableBunAotBinary,
  resolveBunAotTarget
} from './bun-aot-runtime-download'
import { clearUnprovenScannerStart } from './bun-aot-scanner-slow-start'
import { clearStagedBunAotHelperFailures } from './bun-aot-staged-rollout'

export {
  bunAotRuntimeBundledPath,
  bunAotRuntimeDownloadUrl,
  bunAotRuntimeInstallPath
} from './bun-aot-runtime-download'
export {
  initializeInstalledBunAotRuntime,
  trackBunAotRuntimeAutoDisabled,
  trackBunAotRuntimeBootOutcome,
  type BunAotBootInitResult
} from './bun-aot-runtime-boot'

export const BUN_AOT_STALL_TIMEOUT_MS = 15_000
const PROGRESS_BROADCAST_INTERVAL_MS = 100
const NOT_INSTALLED_RESET = {
  state: 'not-installed' as const,
  downloadedBytes: 0,
  totalBytes: null,
  error: null,
  stalledSeconds: 0,
  bundled: false
}

/** Settings hides the row. */
const UNSUPPORTED = { state: 'unsupported' as const, supported: false, binaryPath: null }

export type BunAotRolloutUiState = {
  enrolledByRollout: boolean
  killSwitched: boolean
  disabledAfterFailure?: boolean
}

const DEFAULT_ROLLOUT_UI_STATE: BunAotRolloutUiState = {
  enrolledByRollout: false,
  killSwitched: false,
  disabledAfterFailure: false
}

export class BunAotRuntimeManager {
  private readonly listeners = new Set<(status: BunAotRuntimeStatus) => void>()
  private abortController: AbortController | null = null
  private currentInstallSource: 'manual' | 'auto' | null = null
  private current: BunAotRuntimeStatus
  private lastPublished: BunAotRuntimeStatus

  constructor(
    private readonly userDataPath: string,
    private readonly appVersion: string,
    private readonly options?: {
      resourcesPath?: string
      getRolloutState?: () => BunAotRolloutUiState
      onCircuitBreakerCleared?: () => void
      onNoExecInstallFailure?: () => void
    }
  ) {
    const supported = resolveBunAotTarget() !== null
    const installPath = bunAotRuntimeInstallPath(userDataPath, appVersion)
    const bundledPath = bunAotRuntimeBundledPath(this.options?.resourcesPath)
    const installedPath = getInstalledBunAotRuntimePath()
    const isBundled = bundledPath !== null && installedPath === bundledPath
    const isReady = installedPath !== null && (isBundled || installedPath === installPath)
    this.current = {
      ...NOT_INSTALLED_RESET,
      state: !supported ? 'unsupported' : isReady ? 'ready' : 'not-installed',
      activeInSession: resolveDesktopBunAotRuntimePath() !== null,
      supported,
      binaryPath: isReady ? installedPath : null,
      bundled: isBundled,
      ...this.readRolloutState()
    }
    this.lastPublished = this.current
  }

  private readRolloutState(): BunAotRolloutUiState {
    return this.options?.getRolloutState?.() ?? DEFAULT_ROLLOUT_UI_STATE
  }

  isDownloadActive(): boolean {
    return this.abortController !== null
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
      activeInSession: resolveDesktopBunAotRuntimePath() !== null,
      ...this.readRolloutState()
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

  notifyRolloutStateChanged(): void {
    this.publish({})
  }

  private resolveBinary() {
    return resolveAvailableBunAotBinary({
      userDataPath: this.userDataPath,
      appVersion: this.appVersion,
      resourcesPath: this.options?.resourcesPath
    })
  }

  private isDownloadInFlight(): boolean {
    return (
      this.current.state === 'downloading' ||
      this.current.state === 'stalled' ||
      this.current.state === 'verifying'
    )
  }

  async getStatus(): Promise<BunAotRuntimeStatus> {
    if (!this.current.supported || this.isDownloadInFlight()) {
      return this.current
    }
    const before = this.current
    const available = await this.resolveBinary()
    // A download can publish progress while the filesystem check is pending.
    if (this.current.state !== before.state) {
      return this.current
    }
    if (!available && !canDownloadBunAotRuntime()) {
      this.current = this.nextStatus({ ...NOT_INSTALLED_RESET, ...UNSUPPORTED })
      return this.current
    }
    if (!available && this.current.state === 'error') {
      // Preserve a failed automatic/manual install error so Settings can display recovery UI.
      const updatedError = this.nextStatus({})
      if (!isSameBunAotRuntimeStatus(this.current, updatedError)) {
        this.current = updatedError
      }
      return this.current
    }
    // Why not publish: a read-only status check must not broadcast progress or rewrite the CLI marker.
    const updated = this.nextStatus({
      state: available ? 'ready' : 'not-installed',
      binaryPath: available ? available.path : null,
      bundled: available?.bundled ?? false,
      error: null,
      stalledSeconds: 0
    })
    if (!isSameBunAotRuntimeStatus(this.current, updated)) {
      this.current = updated
    }
    return this.current
  }

  async clearFailureCircuitBreaker(): Promise<void> {
    await Promise.all([
      clearBunAotDisabledAfterFailureMarker(this.userDataPath, this.appVersion),
      clearUnprovenScannerStart(this.userDataPath, this.appVersion),
      clearStagedBunAotHelperFailures(this.userDataPath, this.appVersion)
    ])
    this.options?.onCircuitBreakerCleared?.()
  }

  async install(options?: {
    clearCircuitBreaker?: boolean
    source?: 'manual' | 'auto'
  }): Promise<BunAotRuntimeStatus> {
    const target = resolveBunAotTarget()
    if (!target) {
      return this.publish({ state: 'unsupported', error: 'Unsupported platform or architecture.' })
    }
    if (this.readRolloutState().killSwitched) {
      return this.publish({
        state: 'error',
        error: 'Bun AOT runtime is temporarily paused by a remote safety policy.',
        stalledSeconds: 0
      })
    }
    const incomingSource = options?.source ?? 'manual'
    if (
      this.current.state === 'downloading' ||
      this.current.state === 'verifying' ||
      (this.abortController !== null && this.current.state !== 'stalled') ||
      (this.current.state === 'stalled' &&
        incomingSource === 'auto' &&
        this.currentInstallSource === 'manual')
    ) {
      return this.current
    }
    if (this.current.state === 'stalled') {
      const stalledController = this.abortController
      this.abortController = null
      stalledController?.abort()
    }
    // Reserve the cancellable attempt BEFORE the first await so kill-switch/cancel aborts prep too.
    const controller = new AbortController()
    this.abortController = controller
    this.currentInstallSource = incomingSource
    const isCurrentAttempt = (): boolean =>
      this.abortController === controller && !controller.signal.aborted

    try {
      if (options?.clearCircuitBreaker !== false) {
        await this.clearFailureCircuitBreaker()
      }
      if (!isCurrentAttempt()) {
        return this.current
      }
      const available = await this.resolveBinary()
      if (!isCurrentAttempt()) {
        return this.current
      }
      if (available) {
        return this.publish({
          state: 'ready',
          binaryPath: available.path,
          bundled: available.bundled,
          error: null
        })
      }
      if (!canDownloadBunAotRuntime()) {
        return this.publish(UNSUPPORTED)
      }
      await runManagedBunAotDownload({
        url: bunAotRuntimeDownloadUrl(this.appVersion, target.platform, target.arch),
        installPath: bunAotRuntimeInstallPath(this.userDataPath, this.appVersion),
        platform: target.platform,
        signal: controller.signal,
        stallTimeoutMs: BUN_AOT_STALL_TIMEOUT_MS,
        progressIntervalMs: PROGRESS_BROADCAST_INTERVAL_MS,
        isCurrent: isCurrentAttempt,
        getDownloadedBytes: () => this.current.downloadedBytes,
        onState: (next) => {
          this.publish(next.state === 'downloading' ? { ...NOT_INSTALLED_RESET, ...next } : next)
        },
        onNoExecError: () => {
          void this.options?.onNoExecInstallFailure?.()
        }
      })
      return this.current
    } finally {
      if (this.abortController === controller) {
        this.abortController = null
        this.currentInstallSource = null
      }
    }
  }

  cancel(options?: { autoOnly?: boolean }): BunAotRuntimeStatus {
    if (options?.autoOnly && this.currentInstallSource !== 'auto') {
      return this.current
    }
    const downloading = this.isDownloadInFlight()
    const controller = this.abortController
    if (controller === null && !downloading) {
      return this.current
    }
    this.abortController = null
    this.currentInstallSource = null
    controller?.abort()
    return downloading ? this.publish(NOT_INSTALLED_RESET) : this.current
  }

  async remove(): Promise<BunAotRuntimeStatus> {
    this.cancel()
    await rm(bunAotRuntimeInstallPath(this.userDataPath, this.appVersion), { force: true }).catch(
      () => {}
    )
    await this.clearFailureCircuitBreaker()
    setInstalledBunAotRuntimePath(null)
    trackBunAotLifecycle('removed')
    const bundled = await this.resolveBinary()
    return this.publish({
      ...NOT_INSTALLED_RESET,
      state: bundled ? 'ready' : 'not-installed',
      binaryPath: bundled ? bundled.path : null,
      bundled: bundled?.bundled ?? false
    })
  }
}
