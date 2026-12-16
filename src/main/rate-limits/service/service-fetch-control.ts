import type {
  AntigravityAccountUsage,
  ProviderRateLimits,
  InactiveAntigravityRead
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { InactiveAntigravityQueueHost } from './service-inactive-antigravity'
import { publishedInactiveAntigravityReads } from './inactive-antigravity-read-status'
import {
  ACTIVE_FAILURE_REFETCH_MS,
  MAX_ACTIVE_FAILURE_REFETCH_MS,
  INDIVIDUALLY_REFRESHABLE_PROVIDERS,
  MIN_REFETCH_MS,
  type ActiveRateLimitProvider
} from './service-types'
import { RateLimitServicePublication } from './service-publication'

export abstract class RateLimitServiceFetchControl extends RateLimitServicePublication {
  protected antigravityInFlightAborted = false

  protected isAntigravityLaneBusy(): boolean {
    return (
      this.isAntigravityFetching &&
      (!this.antigravityInFlightAborted || this.antigravityFetchQueued !== null)
    )
  }

  protected waitForFetchIdle(): Promise<void> {
    if (
      !this.isFetching &&
      !this.fullFetchQueued &&
      !this.codexOnlyFetchQueued &&
      !this.claudeOnlyFetchQueued &&
      !this.grokOnlyFetchQueued &&
      !this.kimiOnlyFetchQueued &&
      !this.cursorOnlyFetchQueued &&
      !this.copilotOnlyFetchQueued &&
      !this.openCodeGoOnlyFetchQueued &&
      !this.zcodeOnlyFetchQueued &&
      !this.deepseekOnlyFetchQueued
    ) {
      return Promise.resolve()
    }
    // Explicit refresh waits for its queued follow-up cycle so loading cannot stop at the earlier poll.
    return new Promise((resolve, reject) => {
      this.fetchIdleWaiters.push({ resolve, reject })
    })
  }

  protected resolveFetchIdleWaiters(): void {
    if (
      this.isFetching ||
      this.fullFetchQueued ||
      this.codexOnlyFetchQueued ||
      this.claudeOnlyFetchQueued ||
      this.grokOnlyFetchQueued ||
      this.kimiOnlyFetchQueued ||
      this.cursorOnlyFetchQueued ||
      this.copilotOnlyFetchQueued ||
      this.openCodeGoOnlyFetchQueued ||
      this.zcodeOnlyFetchQueued ||
      this.deepseekOnlyFetchQueued
    ) {
      return
    }
    const waiters = this.fetchIdleWaiters
    this.fetchIdleWaiters = []
    for (const { resolve } of waiters) {
      resolve()
    }
  }

  protected waitForAntigravityFetchIdle(): Promise<void> {
    if (!this.isAntigravityFetching && !this.antigravityFetchQueued) {
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      this.antigravityFetchIdleResolvers.push(resolve)
    })
  }

  protected resolveAntigravityFetchIdleWaiters(): void {
    if (this.isAntigravityFetching || this.antigravityFetchQueued) {
      return
    }
    const resolvers = this.antigravityFetchIdleResolvers
    this.antigravityFetchIdleResolvers = []
    for (const resolve of resolvers) {
      resolve()
    }
  }

  protected abortAntigravityUsageFetch(): void {
    this.antigravityUsageAbortController.abort()
    this.antigravityUsageAbortController = new AbortController()
    this.antigravityFetchQueued = null
    this.inactiveAntigravityQueue.forceQueued = false
    this.antigravityFetchStartedAt = 0
    if (this.isAntigravityFetching) {
      this.antigravityInFlightAborted = true
    }
  }

  protected beginFetchCycle(): AbortController {
    const controller = new AbortController()
    this.activeFetchAbortControllers.add(controller)
    return controller
  }

  protected finishFetchCycle(controller: AbortController): void {
    this.activeFetchAbortControllers.delete(controller)
  }

  protected async runWithFetchAbortSignal(
    fn: (signal: AbortSignal) => Promise<void>
  ): Promise<AbortSignal> {
    const controller = this.beginFetchCycle()
    try {
      await fn(controller.signal)
      return controller.signal
    } finally {
      this.finishFetchCycle(controller)
    }
  }

  protected abortActiveFetchCycle(): void {
    for (const controller of this.activeFetchAbortControllers) {
      controller.abort()
    }
    this.activeFetchAbortControllers.clear()
    this.abortAntigravityUsageFetch()
    this.antigravityTargetUsageReads.abortAll()
  }

  protected clearQueuedFetches(): void {
    this.clearSharedQueuedFetches()
    this.antigravityFetchQueued = null
    this.inactiveAntigravityQueue.forceQueued = false
    this.inactiveAntigravityQueue.signInHolds.clear()
    this.inactiveAntigravityQueue.lastReadAt.clear()
    this.inactiveAntigravityQueue.readStatus.clear()
    this.inactiveAntigravityQueue.inFlightProbes.clear()
    this.inactiveClaudeQueuedForce?.deferred.resolve()
    this.inactiveClaudeQueuedForce = null
  }

  protected clearSharedQueuedFetches(): void {
    this.fullFetchQueued = null
    this.codexOnlyFetchQueued = false
    this.claudeOnlyFetchQueued = false
    this.grokOnlyFetchQueued = false
    this.kimiOnlyFetchQueued = false
    this.cursorOnlyFetchQueued = false
    this.copilotOnlyFetchQueued = false
    this.openCodeGoOnlyFetchQueued = false
    this.zcodeOnlyFetchQueued = false
    this.deepseekOnlyFetchQueued = false
  }

  protected publishedInactiveAntigravityReads(): InactiveAntigravityRead[] {
    return publishedInactiveAntigravityReads(
      this.inactiveAntigravityQueue.readStatus,
      this.antigravityFetchTarget,
      this.antigravityAccounts
    )
  }

  protected buildInactiveAntigravityHost(
    isEnabled: () => boolean,
    providerSignal: (signal: AbortSignal) => AbortSignal,
    publishAccounts: (accounts: AntigravityAccountUsage[], targetKey: string) => void
  ): InactiveAntigravityQueueHost {
    return {
      state: this.inactiveAntigravityQueue,
      target: () => this.antigravityFetchTarget,
      recorder: () => this.antigravityAccountUsageRecorder,
      beginCycle: () => {
        const controller = this.beginFetchCycle()
        return {
          controller,
          signal: AbortSignal.any([
            providerSignal(controller.signal),
            this.antigravityUsageAbortController.signal
          ])
        }
      },
      finishCycle: (c) => this.finishFetchCycle(c),
      isEnabled,
      isStopped: () => this.publicationStopped,
      isActiveLaneFetching: () => this.isAntigravityCycleRunning,
      waitForActiveLaneIdle: () => this.waitForAntigravityFetchIdle(),
      antigravityGeneration: () => this.antigravityFetchGeneration,
      networkProxySettings: () => this.networkProxySettingsResolver?.(),
      publishAccounts,
      publishReadStatus: () => this.pushToRenderer()
    }
  }

  protected resolveAndClearFetchIdleWaiters(): void {
    const waiters = this.fetchIdleWaiters
    this.fetchIdleWaiters = []
    for (const { resolve } of waiters) {
      resolve()
    }
    const antigravityResolvers = this.antigravityFetchIdleResolvers
    this.antigravityFetchIdleResolvers = []
    for (const resolve of antigravityResolvers) {
      resolve()
    }
  }
  /** When a provider's reading was last checked; Claude counts its last completed check. */
  protected providerCheckedAt(
    provider: ActiveRateLimitProvider,
    limits: ProviderRateLimits
  ): number | null {
    return provider === 'claude' ? this.lastClaudeCheckCompletedAt : limits.updatedAt
  }

  /** Whether a failing provider's backoff allows another automatic read now. */
  protected failureRetryDue(provider: ActiveRateLimitProvider, now: number): boolean {
    const throttleMs = INDIVIDUALLY_REFRESHABLE_PROVIDERS.has(provider)
      ? Math.min(
          ACTIVE_FAILURE_REFETCH_MS *
            2 ** Math.max(0, this.activeFailureStreakByProvider[provider] - 1),
          MAX_ACTIVE_FAILURE_REFETCH_MS
        )
      : MIN_REFETCH_MS
    const elapsed = now - this.lastActiveFailureRetryAtByProvider[provider]
    return elapsed < 0 || elapsed >= throttleMs
  }
}
