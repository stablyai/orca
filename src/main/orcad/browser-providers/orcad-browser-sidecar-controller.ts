import type { OrcadBrowserSidecarMode } from '#shared/remote-runtime/serve-supervisor/orcad-browser-sidecar-config'
import { isPlainRecord } from '#shared/validation/plain-record'
import { BrowserError } from '../../browser/browser-error'
import type {
  RuntimeBrowserIdentity,
  RuntimeBrowserUnavailableCause
} from '../../runtime/browser/installation/runtime-browser-commands-factory'
import { OrcadBrowserDormantState } from './orcad-browser-dormant-state'
import {
  OrcadBrowserCleanupError,
  type OrcadBrowserProbeResult,
  type OrcadBrowserProvider
} from './orcad-browser-provider'

type OrcadBrowserSidecarState = 'stopped' | 'starting' | 'running' | 'stopping' | 'disposed'

type OrcadBrowserSidecarControllerOptions = {
  mode: OrcadBrowserSidecarMode
  idleTimeoutMs: number | null
  retryMinDelayMs: number
  retryMaxDelayMs: number
  commandWaitTimeoutMs: number
  startWaitTimeoutMs: number
  probeProvider: (signal: AbortSignal) => Promise<OrcadBrowserProbeResult>
  startProvider: (signal: AbortSignal) => Promise<OrcadBrowserProvider | null>
  onUnavailableCause: (cause: RuntimeBrowserUnavailableCause | null) => void
}

/**
 * Race-safe single-flight lifecycle controller for the orcad browser sidecar.
 * States: stopped | starting | running | stopping | disposed.
 */
export class OrcadBrowserSidecarController {
  private state: OrcadBrowserSidecarState = 'stopped'
  private provider: OrcadBrowserProvider | null = null
  private providerGeneration = 0
  private unsubscribeProvider: (() => void) | null = null
  private probePromise: Promise<void> | null = null
  private startPromise: Promise<void> | null = null
  private stopPromise: Promise<void> | null = null
  private disposePromise: Promise<void> | null = null
  private readonly lifecycleAbort = new AbortController()
  private probeAbort: AbortController | null = null
  private cleanupError: unknown = undefined
  private retryDisabled = false
  private lastStartFailed = false
  private nextRetryAt = 0
  private retryDelayMs: number
  private inFlightOps = 0
  private activeStreams = 0
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private readonly dormant = new OrcadBrowserDormantState()
  private readonly waiters = new Set<() => void>()

  constructor(private readonly options: OrcadBrowserSidecarControllerOptions) {
    this.retryDelayMs = options.retryMinDelayMs
  }

  startInitial(): Promise<void> {
    if (this.options.mode === 'off') {
      this.options.onUnavailableCause({ reason: 'disabled' })
      return Promise.resolve()
    }
    if (this.options.mode === 'eager') {
      return this.beginStart()
    }
    return this.beginProbe()
  }

  getProvider(): OrcadBrowserProvider | null {
    return this.isRunning() ? this.provider : null
  }

  isDisposed(): boolean {
    return this.state === 'disposed'
  }

  isOff(): boolean {
    return this.options.mode === 'off'
  }

  isRetryDisabled(): boolean {
    return this.retryDisabled
  }

  isProbePending(): boolean {
    return this.probePromise !== null
  }

  isRunning(): boolean {
    return this.state === 'running' && this.provider !== null && this.provider.isAvailable()
  }

  /** True when the host has a usable browser engine (either live now or ready to wake on demand). */
  isAvailable(): boolean {
    if (this.state === 'disposed' || this.options.mode === 'off') {
      return false
    }
    if (this.isRunning()) {
      return true
    }
    return (
      this.options.mode === 'on-demand' &&
      !this.retryDisabled &&
      !this.inRetryCooldown() &&
      this.dormant.isAvailableWhileDormant()
    )
  }

  /** True when dormant in on-demand mode with 0 live engine pages (so read-only queries skip launching). */
  isDormant(): boolean {
    return !this.isRunning() && this.isAvailable()
  }

  isConfirmedDefaultProfile(): boolean {
    return this.dormant.isConfirmedDefaultProfile()
  }

  getDefaultProfileEpoch(): number {
    return this.dormant.getDefaultProfileEpoch()
  }

  recordDefaultProfileList(startedEpoch: number, profileId: string | null | undefined): void {
    this.dormant.recordDefaultProfileList(startedEpoch, profileId)
  }

  beginDefaultProfileSet(): number {
    return this.dormant.beginDefaultProfileSet()
  }

  recordDefaultProfileSet(
    setSeq: number,
    profileId: string | null | undefined,
    hasDefaultProfileField: boolean
  ): void {
    this.dormant.recordDefaultProfileSet(setSeq, profileId, hasDefaultProfileField)
  }

  failDefaultProfileSet(): void {
    this.dormant.failDefaultProfileSet()
  }

  beginDefaultProfileDelete(): void {
    this.dormant.beginDefaultProfileDelete()
  }

  endDefaultProfileDelete(deleted: boolean): void {
    this.dormant.endDefaultProfileDelete(deleted)
  }

  /** Resolve the engine default profile while counting the lookup as active work against idle shutdown. */
  async getEngineDefaultProfileId(): Promise<string | null> {
    const activeProvider = this.getProvider()
    if (!activeProvider) {
      return this.dormant.getKnownDefaultProfileId()
    }
    const startedEpoch = this.dormant.getDefaultProfileEpoch()
    if (!activeProvider.getEngineDefaultProfileId) {
      this.dormant.recordDefaultProfileList(startedEpoch, null)
      return null
    }
    const generation = this.providerGeneration
    return this.runAsyncWithActivity(activeProvider, async (provider) => {
      const profileId = await provider.getEngineDefaultProfileId!()
      if (this.providerGeneration === generation) {
        this.dormant.recordDefaultProfileList(startedEpoch, profileId)
      }
      return profileId
    })
  }

  supportsEngineCapability(capability: string): boolean {
    if (!this.isAvailable()) {
      return false
    }
    if (this.isRunning() && this.provider) {
      const supported = this.provider.supportsEngineCapability?.(capability) === true
      this.dormant.recordLiveCapability(capability, supported)
      return supported
    }
    return this.options.mode === 'on-demand' && this.dormant.supportsDormantCapability(capability)
  }

  getIdentity(): RuntimeBrowserIdentity | null {
    if (this.state === 'disposed' || this.options.mode === 'off' || this.retryDisabled) {
      return null
    }
    if (this.isRunning() && this.provider) {
      const liveIdentity = this.provider.identity?.() ?? null
      this.dormant.recordIdentitySupported(liveIdentity !== null)
      if (!liveIdentity) {
        return null
      }
      const activeProvider = this.provider
      return {
        get: () => this.runAsyncWithActivity(activeProvider, () => liveIdentity.get()),
        set: (mode, opts) =>
          this.runAsyncWithActivity(activeProvider, () => liveIdentity.set(mode, opts))
      }
    }
    if (
      this.options.mode === 'on-demand' &&
      !this.inRetryCooldown() &&
      this.dormant.canServeLazyIdentity()
    ) {
      return {
        get: () => this.invokeLazyIdentity((identity) => identity.get()),
        set: (mode, opts) => this.invokeLazyIdentity((identity) => identity.set(mode, opts))
      }
    }
    return null
  }

  async awaitInitialProbe(callerSignal?: AbortSignal): Promise<void> {
    if (!this.probePromise) {
      return
    }
    await waitForCondition(
      this.waiters,
      () => this.probePromise === null || this.isDisposed(),
      this.options.commandWaitTimeoutMs,
      callerSignal
    )
  }

  async ensureStarted(callerSignal?: AbortSignal): Promise<OrcadBrowserProvider | null> {
    if (
      this.options.mode === 'off' ||
      this.isDisposed() ||
      this.retryDisabled ||
      callerSignal?.aborted
    ) {
      return null
    }
    if (this.probePromise) {
      await this.awaitInitialProbe(callerSignal)
    }
    for (let step = 0; step < 4; step += 1) {
      if (this.isDisposed() || this.retryDisabled || callerSignal?.aborted) {
        return null
      }
      if (this.state === 'running' && this.provider) {
        if (this.provider.isAvailable()) {
          this.clearIdleTimer()
          return this.provider
        }
        // Provider died silently without firing onUnexpectedExit; tear down before relaunching.
        this.handleUnexpectedExit(this.providerGeneration)
      }
      if (this.state === 'stopping' && this.stopPromise) {
        await waitForCondition(
          this.waiters,
          () => this.stopPromise === null || this.isDisposed(),
          this.options.commandWaitTimeoutMs,
          callerSignal
        )
        if (callerSignal?.aborted || this.isDisposed() || this.stopPromise !== null) {
          return null
        }
        continue
      }
      if (this.state === 'starting' && this.startPromise) {
        await waitForCondition(
          this.waiters,
          () => this.startPromise === null || this.isDisposed(),
          this.options.startWaitTimeoutMs,
          callerSignal
        )
        return this.getProvider()
      }
      if (this.state === 'stopped') {
        if (performance.now() < this.nextRetryAt) {
          return null
        }
        this.beginStart()
        await waitForCondition(
          this.waiters,
          () => this.startPromise === null || this.isDisposed(),
          this.options.startWaitTimeoutMs,
          callerSignal
        )
        return this.getProvider()
      }
    }
    return this.getProvider()
  }

  /** Track an operation so idle shutdown cannot tear down the sidecar while it runs. */
  runWithActivity(
    provider: OrcadBrowserProvider,
    run: (activeProvider: OrcadBrowserProvider) => unknown
  ): unknown {
    this.clearIdleTimer()
    this.inFlightOps += 1
    let released = false
    const release = (resolved?: unknown): void => {
      if (released) {
        return
      }
      released = true
      this.trackStreamDone(resolved)
      this.inFlightOps = Math.max(0, this.inFlightOps - 1)
      this.maybeScheduleIdleShutdown()
    }
    try {
      const result = run(provider)
      if (result instanceof Promise) {
        return result.then(
          (value) => {
            release(value)
            return value
          },
          (error: unknown) => {
            release()
            throw error
          }
        )
      }
      release(result)
      return result
    } catch (error) {
      release()
      throw error
    }
  }

  async runAsyncWithActivity<T>(
    provider: OrcadBrowserProvider,
    run: (activeProvider: OrcadBrowserProvider) => Promise<T>
  ): Promise<T> {
    this.clearIdleTimer()
    this.inFlightOps += 1
    try {
      const value = await run(provider)
      this.trackStreamDone(value)
      return value
    } finally {
      this.inFlightOps = Math.max(0, this.inFlightOps - 1)
      this.maybeScheduleIdleShutdown()
    }
  }

  dispose(): Promise<void> {
    if (this.disposePromise) {
      return this.disposePromise
    }
    this.state = 'disposed'
    this.clearIdleTimer()
    this.probeAbort?.abort()
    this.lifecycleAbort.abort()
    const activeProvider = this.detachProvider()
    this.notifyWaiters()
    const run = (async () => {
      await this.probePromise
      await this.startPromise
      await this.stopPromise
      if (activeProvider) {
        await activeProvider.stop()
      }
      if (this.cleanupError) {
        throw this.cleanupError
      }
    })()
    this.disposePromise = run
    return run
  }

  private async invokeLazyIdentity<T>(
    call: (identity: RuntimeBrowserIdentity) => Promise<T>
  ): Promise<T> {
    const provider = await this.ensureStarted()
    if (!provider) {
      throw new BrowserError(
        'browser_unavailable',
        'Browser automation is unavailable on this host.'
      )
    }
    return this.runAsyncWithActivity(provider, () => {
      const liveIdentity = provider.identity?.() ?? null
      this.dormant.recordIdentitySupported(liveIdentity !== null)
      if (!liveIdentity) {
        throw new BrowserError(
          'browser_identity_unavailable',
          "This host's browser has no identity setting."
        )
      }
      return call(liveIdentity)
    })
  }

  private beginProbe(): Promise<void> {
    const probeEpoch = this.dormant.beginProbeEpoch()
    const probeAbort = new AbortController()
    this.probeAbort = probeAbort
    const run = Promise.resolve()
      .then(() => this.options.probeProvider(probeAbort.signal))
      .then(
        (result) => {
          if (
            !this.lifecycleAbort.signal.aborted &&
            this.dormant.recordProbeResult(probeEpoch, result)
          ) {
            this.options.onUnavailableCause(result.available ? null : result.cause)
          }
        },
        (error: unknown) => {
          if (!this.lifecycleAbort.signal.aborted && this.dormant.recordProbeFailure(probeEpoch)) {
            console.warn('[orcad] Browser availability probe failed:', error)
            this.options.onUnavailableCause({ reason: 'unknown' })
          }
        }
      )
      .finally(() => {
        if (this.probeAbort === probeAbort) {
          this.probeAbort = null
        }
        if (this.probePromise === run) {
          this.probePromise = null
        }
        this.notifyWaiters()
      })
    this.probePromise = run
    return run
  }

  private beginStart(): Promise<void> {
    this.clearIdleTimer()
    this.state = 'starting'
    const run = Promise.resolve()
      .then(() => this.options.startProvider(this.lifecycleAbort.signal))
      .then(
        async (resolved) => {
          if (!resolved) {
            if (this.state === 'starting') {
              this.state = 'stopped'
            }
            this.lastStartFailed = true
            if (!this.lifecycleAbort.signal.aborted) {
              this.scheduleFailureBackoff()
            }
            return
          }
          if (this.state === 'disposed' || this.lifecycleAbort.signal.aborted) {
            await resolved.stop().catch((error: unknown) => {
              console.warn('[orcad] Late-resolved browser sidecar stop failed:', error)
            })
            return
          }
          this.attachProvider(resolved)
        },
        (error: unknown) => {
          if (this.state === 'starting') {
            this.state = 'stopped'
          }
          this.lastStartFailed = true
          if (error instanceof OrcadBrowserCleanupError) {
            // A partly started child may still hold the profile; do not spawn another on top of it.
            this.cleanupError = error
            this.retryDisabled = true
          } else if (!this.lifecycleAbort.signal.aborted) {
            this.scheduleFailureBackoff()
          }
          if (!this.lifecycleAbort.signal.aborted) {
            console.warn('[orcad] Browser startup failed:', error)
          }
        }
      )
      .finally(() => {
        if (this.startPromise === run) {
          this.startPromise = null
        }
        this.notifyWaiters()
        this.maybeScheduleIdleShutdown()
      })
    this.startPromise = run
    return run
  }

  private attachProvider(resolved: OrcadBrowserProvider): void {
    this.provider = resolved
    this.providerGeneration += 1
    const generation = this.providerGeneration
    this.state = 'running'
    this.lastStartFailed = false
    this.retryDelayMs = this.options.retryMinDelayMs
    this.nextRetryAt = 0
    this.probeAbort?.abort()
    this.dormant.recordAttachedProvider(resolved)
    if (resolved.isAvailable()) {
      this.options.onUnavailableCause(null)
    }
    const unsubActivity = resolved.onActivityChanged?.(() => {
      if (this.providerGeneration === generation) {
        this.maybeScheduleIdleShutdown()
      }
    })
    const unsubExit = resolved.onUnexpectedExit?.(() => {
      this.handleUnexpectedExit(generation)
    })
    this.unsubscribeProvider = () => {
      unsubActivity?.()
      unsubExit?.()
    }
  }

  private detachProvider(): OrcadBrowserProvider | null {
    const existing = this.provider
    this.provider = null
    this.providerGeneration += 1
    this.unsubscribeProvider?.()
    this.unsubscribeProvider = null
    return existing
  }

  private handleUnexpectedExit(generation: number): void {
    if (this.state !== 'running' || this.providerGeneration !== generation) {
      return
    }
    const crashed = this.detachProvider()
    if (!crashed) {
      return
    }
    this.beginStop(crashed)
  }

  private beginStop(retiring: OrcadBrowserProvider): Promise<void> {
    this.clearIdleTimer()
    if (this.state !== 'disposed') {
      this.state = 'stopping'
    }
    const stopRun = Promise.resolve()
      .then(() => retiring.stop())
      .catch((error: unknown) => {
        console.warn('[orcad] Browser sidecar stop failed:', error)
      })
      .finally(() => {
        if (this.stopPromise === stopRun) {
          this.stopPromise = null
        }
        if (this.state === 'stopping') {
          this.state = 'stopped'
        }
        this.notifyWaiters()
      })
    this.stopPromise = stopRun
    return stopRun
  }

  private getOpenPageCount(): number {
    return this.provider?.getOpenPageCount?.() ?? 0
  }

  private isIdleEligible(): boolean {
    return (
      this.options.mode === 'on-demand' &&
      this.options.idleTimeoutMs !== null &&
      this.state === 'running' &&
      this.provider !== null &&
      this.inFlightOps === 0 &&
      this.activeStreams === 0 &&
      this.getOpenPageCount() === 0
    )
  }

  private maybeScheduleIdleShutdown(): void {
    if (!this.isIdleEligible()) {
      this.clearIdleTimer()
      return
    }
    if (this.idleTimer !== null) {
      return
    }
    const expectedGeneration = this.providerGeneration
    const timer = setTimeout(() => {
      if (this.idleTimer === timer) {
        this.idleTimer = null
      }
      if (this.providerGeneration !== expectedGeneration || !this.isIdleEligible()) {
        return
      }
      if (this.provider?.isAvailable()) {
        this.dormant.refreshLiveProviderFeatures(this.provider)
      }
      const retiring = this.detachProvider()
      if (retiring) {
        this.beginStop(retiring)
      }
    }, this.options.idleTimeoutMs!)
    timer.unref?.()
    this.idleTimer = timer
  }

  private clearIdleTimer(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
  }

  private inRetryCooldown(): boolean {
    return this.lastStartFailed && performance.now() < this.nextRetryAt
  }

  private scheduleFailureBackoff(): void {
    this.nextRetryAt = performance.now() + this.retryDelayMs
    this.retryDelayMs = Math.min(this.retryDelayMs * 2, this.options.retryMaxDelayMs)
  }

  private trackStreamDone(value: unknown): void {
    const done = extractStreamDonePromise(value)
    if (!done) {
      return
    }
    this.activeStreams += 1
    this.clearIdleTimer()
    void done.finally(() => {
      this.activeStreams = Math.max(0, this.activeStreams - 1)
      this.maybeScheduleIdleShutdown()
    })
  }

  private notifyWaiters(): void {
    for (const notify of this.waiters) {
      notify()
    }
  }
}

function extractStreamDonePromise(value: unknown): Promise<unknown> | null {
  if (!isPlainRecord(value)) {
    return null
  }
  if (value.done instanceof Promise) {
    return value.done
  }
  if (isPlainRecord(value.session) && value.session.done instanceof Promise) {
    return value.session.done
  }
  return null
}

function waitForCondition(
  waiters: Set<() => void>,
  isSettled: () => boolean,
  timeoutMs: number,
  callerSignal?: AbortSignal
): Promise<void> {
  if (isSettled() || callerSignal?.aborted) {
    return Promise.resolve()
  }
  return new Promise<void>((resolve) => {
    let done = false
    const finish = (): void => {
      if (done) {
        return
      }
      done = true
      clearTimeout(timer)
      waiters.delete(onNotify)
      callerSignal?.removeEventListener('abort', finish)
      resolve()
    }
    const onNotify = (): void => {
      if (isSettled()) {
        finish()
      }
    }
    const timer = setTimeout(finish, timeoutMs)
    timer.unref?.()
    waiters.add(onNotify)
    callerSignal?.addEventListener('abort', finish, { once: true })
  })
}
