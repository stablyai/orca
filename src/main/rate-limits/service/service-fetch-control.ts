import { isCodexFullGateRecent } from './service-window-lifecycle'
import { failureRetryThrottleMs } from './service-poll-scheduler'
import type { ActiveRateLimitProvider, InternalRateLimitState } from './service-types'
import type {
  ProviderRateLimits,
  AntigravityAccountUsage,
  InactiveAntigravityRead,
  UsageReadingAccount
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { InactiveAntigravityQueueHost } from './service-inactive-antigravity'
import { publishedInactiveAntigravityReads } from './inactive-antigravity-read-status'
import { MuseWeeklyExpiry, withoutExpiredMuseWeekly } from './service-muse-usage-fetch'
import { RateLimitServicePublication } from './service-publication'
import type {
  CodexHostCommandResolver,
  CodexRateLimitFetchOptions
} from '../providers/codex/codex-rate-limit-fetch-options'

export abstract class RateLimitServiceFetchControl extends RateLimitServicePublication {
  /** When a provider's reading was last checked; Claude counts its last completed check. */
  protected providerCheckedAt(
    provider: ActiveRateLimitProvider,
    limits: ProviderRateLimits
  ): number | null {
    return provider === 'claude' ? this.lastClaudeCheckCompletedAt : limits.updatedAt
  }

  /** Whether a failing provider's backoff allows another automatic read now. */
  protected failureRetryDue(p: ActiveRateLimitProvider, now: number): boolean {
    const dt = now - this.lastActiveFailureRetryAtByProvider[p]
    return dt < 0 || dt >= failureRetryThrottleMs(p, this.activeFailureStreakByProvider[p])
  }

  protected codexGateAt(limits: ProviderRateLimits | null, now: number): number | undefined {
    return isCodexFullGateRecent(
      this.lastCodexFullGate,
      this.codexFetchGeneration,
      this.codexFetchTarget,
      limits,
      now
    )
      ? this.lastCodexFullGate?.at
      : undefined
  }

  protected readonly museWeeklyExpiry = new MuseWeeklyExpiry()

  protected override updateState(next: InternalRateLimitState): void {
    super.updateState(next)
    this.watchMuseWeeklyExpiry()
  }

  protected watchMuseWeeklyExpiry(): void {
    this.museWeeklyExpiry.watch(this.state.muse, () =>
      this.updateState({ ...this.state, muse: withoutExpiredMuseWeekly(this.state.muse) })
    )
  }

  protected antigravityInFlightAborted = false
  private resolveCodexHostCommand?: CodexHostCommandResolver

  setCodexHostCommandResolver(resolver: CodexHostCommandResolver): void {
    this.resolveCodexHostCommand = resolver
  }

  protected codexProbeOptions(home: {
    homePath: string | null
    readingAccount?: UsageReadingAccount
  }): CodexRateLimitFetchOptions {
    const { homePath: codexHomePath, readingAccount } = home
    // A host-wide wrapper cannot attest which login it used for a managed or shared home.
    const systemDefault = readingAccount?.runtime === 'host' && readingAccount.accountId === null
    return {
      codexHomePath,
      readingAccount,
      resolveHostCommand: systemDefault ? this.resolveCodexHostCommand : undefined
    }
  }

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
}
