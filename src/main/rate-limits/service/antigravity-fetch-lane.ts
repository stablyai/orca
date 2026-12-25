import type { LocalAccountRuntimeTarget } from '../../../shared/agent-accounts/local-account-runtime'
import type { ActiveReadings } from './active-readings'
import {
  mergeAntigravityQueuedFetch,
  runWithAntigravityOriginProbeMode,
  type AntigravityFetchOptions,
  type AntigravityQueuedFetch
} from './antigravity-reading-fetch'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import type { ProviderUsageGate } from './provider-usage-gate'

/** Antigravity's own read queue, so slow `agy` CLI probes never delay the other providers. */
export class AntigravityFetchLane {
  isFetching = false
  /** False while a queued read still waits for the inactive-account pass to end. */
  isCycleRunning = false
  queued: AntigravityQueuedFetch | null = null
  startedAt = 0
  inFlightAborted = false
  private idleResolvers: (() => void)[] = []
  private abortController = new AbortController()

  constructor(
    private readonly deps: {
      gate: ProviderUsageGate
      readings: ActiveReadings
      isStopped: () => boolean
      target: () => LocalAccountRuntimeTarget
      inactivePass: () => Promise<void> | null
      runCycle: (signal: AbortSignal, options: AntigravityQueuedFetch) => Promise<void>
      onSettled: () => void
    }
  ) {}

  get signal(): AbortSignal {
    return this.abortController.signal
  }

  async fetch(options?: AntigravityFetchOptions): Promise<void> {
    const { gate, readings } = this.deps
    const allowDisabled = options?.allowDisabled === true
    if (!allowDisabled && !gate.isEnabled('antigravity')) {
      const disabledSnapshot = providerDisabledUsageSnapshot('antigravity')
      if (readings.current.antigravity !== disabledSnapshot) {
        readings.set('antigravity', disabledSnapshot)
      }
      return
    }
    if (this.isFetching) {
      if (options?.force) {
        this.queued = mergeAntigravityQueuedFetch(this.queued, {
          force: true,
          allowDisabled,
          origin: options.origin
        })
        return this.waitForIdle()
      }
      if (this.inFlightAborted) {
        this.queued ??= { force: false, origin: options?.origin }
      }
      return
    }
    return this.runQueue({ ...options, force: options?.force ?? false })
  }

  isBusy(): boolean {
    return this.isFetching && (!this.inFlightAborted || this.queued !== null)
  }

  waitForIdle(): Promise<void> {
    if (!this.isFetching && !this.queued) {
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      this.idleResolvers.push(resolve)
    })
  }

  abort(): void {
    this.abortController.abort()
    this.abortController = new AbortController()
    this.queued = null
    this.startedAt = 0
    if (this.isFetching) {
      this.inFlightAborted = true
    }
  }

  releaseWaiters(): void {
    const resolvers = this.idleResolvers
    this.idleResolvers = []
    for (const resolve of resolvers) {
      resolve()
    }
  }

  private resolveIdleWaiters(): void {
    if (this.isFetching || this.queued) {
      return
    }
    this.releaseWaiters()
  }

  private async runQueue(first: AntigravityQueuedFetch): Promise<void> {
    const { isStopped, target, runCycle, onSettled } = this.deps
    this.isFetching = true
    try {
      const inactivePass = this.deps.inactivePass()
      if (inactivePass) {
        await inactivePass.catch(() => {})
      }
      this.isCycleRunning = true
      let next: AntigravityQueuedFetch | null = first
      while (next && !isStopped()) {
        this.inFlightAborted = false
        const signal = this.abortController.signal
        const current = next
        await runWithAntigravityOriginProbeMode(current.origin, target(), () =>
          runCycle(signal, current)
        )
        if (isStopped()) {
          break
        }
        next = this.queued
        this.queued = null
      }
    } finally {
      this.isCycleRunning = false
      this.isFetching = false
      this.inFlightAborted = false
      // A request queued after stop() or before a throw would otherwise strand its waiters.
      this.queued = null
      this.resolveIdleWaiters()
      onSettled()
    }
  }
}
