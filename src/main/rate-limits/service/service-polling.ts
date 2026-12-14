import {
  collectActiveProviderStates,
  computeNextFailureRetryAt,
  dueScheduledFailureRetryProviders,
  failureRetryThrottleMs,
  planActiveWindowRefresh,
  shouldRefreshAntigravityReading
} from './service-poll-scheduler'
import { RateLimitServiceCodebuddyLane } from './service-codebuddy-lane'
import {
  canBootstrapVisibleRateLimitWindow,
  isCodexFullGateRecent,
  isWatchedRateLimitWindow
} from './service-window-lifecycle'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import {
  DEFERRED_STARTUP_ACTIVE_REFRESH_MS,
  normalizePollingInterval,
  type ActiveProviderState,
  type ActiveRateLimitProvider,
  type ActiveWindowRefreshPlan
} from './service-types'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'

export abstract class RateLimitServicePolling extends RateLimitServiceCodebuddyLane {
  setPollingInterval(ms: number): void {
    this.pollInterval = normalizePollingInterval(ms)
    this.pollScheduler.clear()
    this.pollScheduler.markRegularPoll(Date.now())
    this.syncPollTimer()
  }

  protected override onFetchQueueSettled(): void {
    this.syncPollTimer()
  }

  protected syncPollTimer(): void {
    this.pollScheduler.sync({
      isStopped: () => this.publicationStopped,
      isWatched: () => this.shouldBackgroundPoll(),
      pollInterval: this.pollInterval,
      nextFailureRetryAt: (now) =>
        computeNextFailureRetryAt({
          now,
          fetchThrewAt: this.fetchThrewAt,
          isWithinRefetchLimit: (since) => this.isWithinRefetchLimit(since),
          activeProviders: this.getActiveProviderState(),
          isRetryAfterActive: (limits) => this.isRetryAfterActive(limits),
          shouldSkipAutomatedFetch: (provider, limits) =>
            this.shouldSkipAutomatedFetch(provider, limits),
          isAntigravityLaneBusy: this.isAntigravityLaneBusy(),
          isFetching: this.isFetching,
          streaks: this.activeFailureStreakByProvider,
          lastRetryAt: this.lastActiveFailureRetryAtByProvider
        }),
      onRegularPoll: () => this.fetchAll(),
      onFailureRetry: () => this.runScheduledFailureRetries(),
      resync: () => this.syncPollTimer()
    })
  }

  protected stopTimer(): void {
    this.pollScheduler.stop()
  }

  protected scheduleDeferredStartupRefresh(): void {
    this.clearDeferredStartupRefresh()
    this.deferredStartupRefreshTimer = setTimeout(() => {
      this.deferredStartupRefreshTimer = null
      void this.refreshIfWatched({ allowVisibleBootstrap: true })
    }, DEFERRED_STARTUP_ACTIVE_REFRESH_MS)
  }

  protected clearDeferredStartupRefresh(): void {
    clearTimeout(this.deferredStartupRefreshTimer ?? undefined)
    this.deferredStartupRefreshTimer = null
  }

  protected canBootstrapVisibleWindow(): boolean {
    return canBootstrapVisibleRateLimitWindow(this.mainWindow, this.getActiveProviderState())
  }

  protected shouldBackgroundPoll(): boolean {
    return isWatchedRateLimitWindow(this.usageViewers, this.mainWindow)
  }

  protected getActiveProviderState(): ActiveProviderState[] {
    return collectActiveProviderStates(
      this.state,
      (provider) => this.isProviderActiveForPolling(provider),
      this.isClaudeOAuthUsageEnabled()
    )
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
    const throttleMs = failureRetryThrottleMs(
      provider,
      this.activeFailureStreakByProvider[provider]
    )
    const elapsed = now - this.lastActiveFailureRetryAtByProvider[provider]
    return elapsed < 0 || elapsed >= throttleMs
  }

  protected getActiveWindowRefreshPlan(now: number): ActiveWindowRefreshPlan {
    return planActiveWindowRefresh({
      now,
      activeProviders: this.getActiveProviderState(),
      codexGateIsRecent: (limits) =>
        isCodexFullGateRecent(
          this.lastCodexFullGate,
          this.codexFetchGeneration,
          this.codexFetchTarget,
          limits,
          now
        ),
      isAntigravityLaneBusy: this.isAntigravityLaneBusy(),
      shouldSkipAutomatedFetch: (provider, limits) =>
        this.shouldSkipAutomatedFetch(provider, limits),
      providerCheckedAt: (provider, limits) => this.providerCheckedAt(provider, limits),
      isRetryAfterActive: (limits) => this.isRetryAfterActive(limits),
      failureRetryDue: (provider) => this.failureRetryDue(provider, now)
    })
  }

  protected async runActiveWindowRefreshPlan(plan: ActiveWindowRefreshPlan): Promise<void> {
    if (plan.kind === 'none' || this.isWithinRefetchLimit(this.fetchThrewAt)) {
      return
    }
    if (plan.kind === 'full') {
      const now = Date.now()
      for (const { provider: p, limits } of this.getActiveProviderState()) {
        const ready = p === 'antigravity' ? !this.isAntigravityLaneBusy() : !this.isFetching
        if (ready && limits?.status === 'error' && !this.shouldSkipAutomatedFetch(p, limits)) {
          this.lastActiveFailureRetryAtByProvider[p] = now
        }
      }
      await this.fetchAll({ startedAt: now })
      return
    }
    const sharedProviders = plan.providers.filter((provider) => provider !== 'antigravity')
    if (plan.providers.includes('antigravity') && !this.isAntigravityLaneBusy()) {
      this.lastActiveFailureRetryAtByProvider.antigravity = Date.now()
      void this.fetchAntigravityOnly().catch(() => {})
    }
    if (sharedProviders.length === 0 || this.isFetching) {
      if (this.isFetching && sharedProviders.includes('kimi') && this.state.kimi === null) {
        void this.fetchMissingKimiUsage().catch(() => {})
      }
      return
    }
    const now = Date.now()
    sharedProviders.forEach((provider) => {
      this.lastActiveFailureRetryAtByProvider[provider] = now
    })
    const singleFetchers: Partial<Record<ActiveRateLimitProvider, () => Promise<void>>> = {
      claude: () => this.fetchClaudeOnly(),
      codex: () => this.fetchCodexOnly(),
      kimi: () => this.fetchKimiOnly(),
      grok: () => this.fetchGrokOnly()
    }
    for (const provider of sharedProviders) {
      await singleFetchers[provider]?.()
    }
  }

  reconcileProviderUsage(options: { triggerRefresh?: boolean } = {}): boolean {
    return this.reconcileProviderUsageInternal({ ...options, queueKimiWhileFetching: false })
      .reEnabled
  }

  protected reconcileProviderUsageInternal(
    options: { triggerRefresh?: boolean; queueKimiWhileFetching?: boolean } = {}
  ): { reEnabled: boolean; sharedReEnabled: boolean; antigravityReEnabled: boolean } {
    const res = this.providerUsageGate.reconcileState(this.state, this.usageViewers > 0, (p) => {
      this.activeFailureStreakByProvider[p] = 0
      if (p === 'kimi') {
        this.clearQueuedKimiFetch()
      } else if (p === 'antigravity') {
        this.antigravityFetchQueued = null
        this.antigravityFetchStartedAt = 0
        this.antigravityTargetUsageReads.abortAll()
        this.antigravityInFlightAborted ||= this.isAntigravityFetching
      }
    })
    if (res.stateChanged) {
      this.updateState(res.nextState)
    }
    this.syncPollTimer()
    if (this.shouldBackgroundPoll()) {
      const now = Date.now()
      const trigger = options.triggerRefresh !== false
      if (trigger && res.antigravityReEnabled) {
        this.triggerAntigravityLaneRefresh(now)
      }
      if (trigger && (res.sharedReEnabled || res.configuredOnlyChanged)) {
        if (this.isFetching) {
          if (res.configuredOnlyChanged || this.getActiveWindowRefreshPlan(now).kind !== 'none') {
            this.fullFetchQueued ??= { force: false }
          }
        } else {
          void (res.configuredOnlyChanged ? this.fetchAll() : this.refreshIfWatched()).catch(
            () => {}
          )
        }
      } else if (
        !res.sharedReEnabled &&
        !res.configuredOnlyChanged &&
        res.kimiReEnabled &&
        (trigger || (options.queueKimiWhileFetching !== false && this.isFetching)) &&
        this.shouldRefreshProviderNow('kimi', now)
      ) {
        void this.fetchMissingKimiUsage().catch(() => {})
      }
    }
    return res
  }

  protected override canRunQueuedKimiFetch(): boolean {
    return this.shouldBackgroundPoll() && this.shouldRefreshProviderNow('kimi', Date.now())
  }

  protected shouldRefreshAntigravityNow(now: number): boolean {
    return this.shouldRefreshProviderNow('antigravity', now)
  }

  private shouldRefreshProviderNow(provider: 'antigravity' | 'kimi', now: number): boolean {
    const limits = this.state[provider]
    return shouldRefreshAntigravityReading({
      active: this.isProviderActiveForPolling(provider),
      limits,
      now,
      shouldSkipAutomatedFetch: this.shouldSkipAutomatedFetch(provider, limits),
      checkedAt: limits ? this.providerCheckedAt(provider, limits) : null,
      isRetryAfterActive: this.isRetryAfterActive(limits),
      failureRetryDue: this.failureRetryDue(provider, now)
    })
  }

  protected triggerAntigravityLaneRefresh(now: number): void {
    if (!this.shouldRefreshAntigravityNow(now) || this.isAntigravityLaneBusy()) {
      return
    }
    if (this.state.antigravity?.status === 'error') {
      this.lastActiveFailureRetryAtByProvider.antigravity = now
    }
    void this.fetchAntigravityOnly().catch(() => {})
  }

  private async runScheduledFailureRetries(): Promise<void> {
    if (!this.shouldBackgroundPoll() || this.publicationStopped) {
      return
    }
    const providers = dueScheduledFailureRetryProviders({
      activeProviders: this.getActiveProviderState(),
      isRetryAfterActive: (limits) => this.isRetryAfterActive(limits),
      shouldSkipAutomatedFetch: (p, limits) => this.shouldSkipAutomatedFetch(p, limits),
      failureRetryDue: (p) => this.failureRetryDue(p, Date.now())
    })
    if (providers.length > 0) {
      await this.runActiveWindowRefreshPlan({ kind: 'providers', providers })
    }
  }

  protected refreshChangedCredentialProviders(isAllowed = (): boolean => true): Promise<void> {
    const canContinue = (): boolean => !this.publicationStopped && isAllowed()
    return this.credentialChangeWatcher.refreshAndDispatch({
      getLimits: (p) => this.state[p],
      canContinue,
      isEligible: (p) =>
        canContinue() &&
        this.isProviderActiveForPolling(p) &&
        (p !== 'claude' || this.isClaudeOAuthUsageEnabled()) &&
        !this.isRetryAfterActive(this.state[p]) &&
        !this.shouldSkipAutomatedFetch(p, this.state[p]),
      resetBackoff: (p, now) => {
        this.activeFailureStreakByProvider[p] = 0
        this.lastActiveFailureRetryAtByProvider[p] = now
      },
      canDeferToFullPlan: (now) =>
        !this.isFetching &&
        !this.isWithinRefetchLimit(this.fetchThrewAt) &&
        this.getActiveWindowRefreshPlan(now).kind === 'full',
      fetchProvider: (p) =>
        p === 'claude'
          ? this.fetchClaudeOnly({ force: true })
          : p === 'codex'
            ? this.fetchCodexOnly({ force: true })
            : p === 'codebuddy'
              ? // Watcher-driven, not user-manual: the rejection lock still applies.
                this.fetchCodebuddyOnly({ force: true })
              : this.fetchKimiOnly({ force: true })
    })
  }

  protected async refreshIfWatched(options?: { allowVisibleBootstrap?: boolean }): Promise<void> {
    const isAllowed = (): boolean =>
      this.shouldBackgroundPoll() ||
      (options?.allowVisibleBootstrap === true && this.canBootstrapVisibleWindow())
    if (isAllowed()) {
      await this.refreshChangedCredentialProviders(isAllowed)
      if (!this.publicationStopped && isAllowed()) {
        await this.runActiveWindowRefreshPlan(this.getActiveWindowRefreshPlan(Date.now()))
      }
    }
  }

  invalidateDeepSeekCredentialState(): void {
    this.providerUsageGate.clearSuspendedReading('deepseek')
    this.deepseekFetchGeneration += 1
    this.updateState({
      ...this.state,
      deepseek: this.isProviderUsageEnabled('deepseek')
        ? this.withFetchingStatus(null, 'deepseek')
        : providerDisabledUsageSnapshot('deepseek')
    })
  }
}
