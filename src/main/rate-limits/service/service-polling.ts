import { isBackgroundRefreshSuspended } from '../../power/system-power-lifecycle'
import { nextReset } from './service-reset-poll'
import { RateLimitServiceFetchQueue } from './service-fetch-queue'
import {
  computeNextFailureRetryAt,
  dueScheduledFailureRetryProviders,
  planActiveWindowRefresh,
  shouldRefreshAntigravityReading
} from './service-poll-scheduler'
import {
  canBootstrapVisibleRateLimitWindow,
  isWatchedRateLimitWindow
} from './service-window-lifecycle'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import {
  DEFERRED_STARTUP_ACTIVE_REFRESH_MS,
  normalizePollingInterval,
  type ActiveRateLimitProvider,
  type ActiveWindowRefreshPlan
} from './service-types'

export abstract class RateLimitServicePolling extends RateLimitServiceFetchQueue {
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
      nextResetAt: (now) => this.planReset(now).at,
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
      onRegularPoll: () => this.fetchAll({ scheduled: true }),
      onOneOff: (retryDue) => this.runScheduledOneOff(retryDue),
      resync: () => this.syncPollTimer()
    })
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

  protected getActiveWindowRefreshPlan(now: number): ActiveWindowRefreshPlan {
    return planActiveWindowRefresh({
      now,
      activeProviders: this.getActiveProviderState(),
      codexGateIsRecent: (limits) => this.codexGateAt(limits, now) !== undefined,
      isAntigravityLaneBusy: this.isAntigravityLaneBusy(),
      shouldSkipAutomatedFetch: (provider, limits) =>
        this.shouldSkipAutomatedFetch(provider, limits),
      providerCheckedAt: (provider, limits) => this.providerCheckedAt(provider, limits),
      isRetryAfterActive: (limits) => this.isRetryAfterActive(limits),
      failureRetryDue: (provider) => this.failureRetryDue(provider, now)
    })
  }

  private readonly singleFetchers: Partial<Record<ActiveRateLimitProvider, () => Promise<void>>> = {
    claude: () => this.fetchClaudeOnly(),
    codex: () => this.fetchCodexOnly(),
    kimi: () => this.fetchKimiOnly(),
    grok: () => this.fetchGrokOnly(),
    cursor: () => this.fetchCursorOnly(),
    copilot: () => this.fetchCopilotOnly(),
    'opencode-go': () => this.fetchOpenCodeGoOnly(),
    zcode: () => this.fetchZcodeOnly(),
    deepseek: () => this.fetchDeepSeekOnly()
  }

  private planReset(now: number) {
    if (isBackgroundRefreshSuspended()) {
      return { at: Infinity, provider: undefined }
    }
    const state = { ...this.state, antigravity: this.publishedAntigravity() }
    return nextReset({
      active: this.getActiveProviderState(state).filter(({ provider: p }) =>
        p === 'antigravity'
          ? !this.isAntigravityFetching
          : !this.isFetching && this.singleFetchers[p]
      ),
      admitted: this.resetReads,
      last: this.lastActiveFailureRetryAtByProvider,
      claudeCheckedAt: this.lastClaudeCheckCompletedAt,
      codexGateAt: this.codexGateAt(this.state.codex, now) ?? 0,
      fetchThrewAt: this.fetchThrewAt
    })
  }

  protected async runActiveWindowRefreshPlan(
    plan: ActiveWindowRefreshPlan,
    reset = false
  ): Promise<void> {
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
      void this.fetchAntigravityOnly({ switchRetry: reset }).catch(() => {})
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
    for (const provider of sharedProviders) {
      await this.singleFetchers[provider]?.()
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

  private async runScheduledOneOff(retryDue: boolean): Promise<void> {
    if (!this.shouldBackgroundPoll() || this.publicationStopped) {
      return
    }
    const now = Date.now()
    const providers = dueScheduledFailureRetryProviders({
      activeProviders: retryDue ? this.getActiveProviderState() : [],
      isRetryAfterActive: (limits) => this.isRetryAfterActive(limits),
      shouldSkipAutomatedFetch: (p, limits) => this.shouldSkipAutomatedFetch(p, limits),
      failureRetryDue: (p) => this.failureRetryDue(p, now)
    })
    if (providers.length > 0) {
      return this.runActiveWindowRefreshPlan({ kind: 'providers', providers })
    }
    const { provider, at } = this.planReset(now)
    if (provider && at <= now) {
      this.resetReads.add(provider)
      const plan: ActiveWindowRefreshPlan = { kind: 'providers', providers: [provider] }
      void this.runActiveWindowRefreshPlan(plan, true).catch(() => {})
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
        this.lastClaudeCheckCompletedAt = p === 'claude' ? null : this.lastClaudeCheckCompletedAt
      },
      canDeferToFullPlan: (now) =>
        !this.isFetching &&
        !this.isWithinRefetchLimit(this.fetchThrewAt) &&
        this.getActiveWindowRefreshPlan(now).kind === 'full',
      fetchProvider: (p) =>
        ({
          claude: () => this.fetchClaudeOnly({ force: true }),
          codex: () => this.fetchCodexOnly({ force: true }),
          grok: () => this.fetchGrokOnly({ force: true }),
          kimi: () => this.fetchKimiOnly({ force: true })
        })[p]()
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
