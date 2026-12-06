import { RateLimitServiceFetchQueue } from './service-fetch-queue'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import {
  ACTIVE_FAILURE_REFETCH_MS,
  DEFERRED_STARTUP_ACTIVE_REFRESH_MS,
  INDIVIDUALLY_REFRESHABLE_PROVIDERS,
  MAX_ACTIVE_FAILURE_REFETCH_MS,
  MIN_REFETCH_MS,
  normalizePollingInterval,
  type ActiveProviderState,
  type ActiveRateLimitProvider,
  type ActiveWindowRefreshPlan
} from './service-types'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'

export abstract class RateLimitServicePolling extends RateLimitServiceFetchQueue {
  private nextWatchedPollAt = Infinity
  private nextCodexAutoResetAt = Infinity
  private codexAutoResetPoller: (() => Promise<void>) | null = null

  setPollingInterval(ms: number): void {
    this.pollInterval = normalizePollingInterval(ms)
    if (this.timer) {
      this.nextWatchedPollAt = performance.now() + this.pollInterval
      this.schedulePoll()
    }
  }

  setCodexAutoResetPoller(poller: (() => Promise<void>) | null): void {
    if (this.codexAutoResetPoller === poller) {
      return
    }
    this.codexAutoResetPoller = poller
    if (this.timer) {
      this.nextCodexAutoResetAt = poller ? performance.now() : Infinity
      this.schedulePoll()
    }
  }

  protected startTimer(): void {
    const now = performance.now()
    this.nextWatchedPollAt = now + this.pollInterval
    this.nextCodexAutoResetAt = this.codexAutoResetPoller ? now : Infinity
    this.schedulePoll()
  }

  private schedulePoll(): void {
    // Opt-in checks share the timer without changing the watched providers’ cadence.
    this.stopTimer()
    const next = Math.min(this.nextWatchedPollAt, this.nextCodexAutoResetAt)
    this.timer = setTimeout(() => this.poll(), Math.max(1, Math.ceil(next - performance.now())))
  }

  private poll(): void {
    const now = performance.now()
    const updateWatchedUsage = this.nextWatchedPollAt <= now
    const checkCodexReset = this.nextCodexAutoResetAt <= now ? this.codexAutoResetPoller : null
    if (updateWatchedUsage) {
      this.nextWatchedPollAt = now + this.pollInterval
    }
    if (checkCodexReset) {
      this.nextCodexAutoResetAt = now + MIN_REFETCH_MS
    }
    this.schedulePoll()
    if (updateWatchedUsage && this.shouldBackgroundPoll()) {
      void this.fetchAll()
    }
    if (checkCodexReset) {
      void checkCodexReset().catch((error: unknown) => {
        console.warn('[codex-accounts] Could not check the expiring reset credit:', error)
      })
    }
  }

  protected stopTimer(): void {
    clearTimeout(this.timer ?? undefined)
    this.timer = null
  }

  protected scheduleDeferredStartupRefresh(): void {
    this.clearDeferredStartupRefresh()
    this.deferredStartupRefreshTimer = setTimeout(() => {
      this.deferredStartupRefreshTimer = null
      void this.refreshIfWatched()
    }, DEFERRED_STARTUP_ACTIVE_REFRESH_MS)
  }

  protected clearDeferredStartupRefresh(): void {
    if (this.deferredStartupRefreshTimer) {
      clearTimeout(this.deferredStartupRefreshTimer)
      this.deferredStartupRefreshTimer = null
    }
  }

  protected shouldBackgroundPoll(): boolean {
    // Poll only while someone watches: a paired client's stream, or the focused desktop window.
    if (this.usageViewers > 0) {
      return true
    }
    if (!this.mainWindow || this.mainWindow.isDestroyed()) {
      return false
    }
    // UI-only polling pauses while inactive to save CLI/API budget; activation refreshes it.
    if (!this.mainWindow.isVisible() || this.mainWindow.isMinimized()) {
      return false
    }
    return this.mainWindow.isFocused()
  }

  protected getActiveProviderState(): ActiveProviderState[] {
    // Exhaustive provider keys prevent new providers from silently missing startup-error recovery.
    const byProvider: Record<ActiveRateLimitProvider, ProviderRateLimits | null> = {
      claude: this.state.claude,
      codex: this.state.codex,
      gemini: this.state.gemini,
      'opencode-go': this.state.opencodeGo,
      kimi: this.state.kimi,
      minimax: this.state.minimax,
      grok: this.state.grok,
      antigravity: this.state.antigravity,
      cursor: this.state.cursor,
      copilot: this.state.copilot,
      zcode: this.state.zcode,
      muse: this.state.muse,
      deepseek: this.state.deepseek
    }
    // Disabled or hidden providers keep settled snapshots and must not force full refresh cycles.
    return Object.entries(byProvider)
      .filter(([provider]) => this.isProviderActiveForPolling(provider as ActiveRateLimitProvider))
      .filter(([provider]) => provider !== 'claude' || this.isClaudeOAuthUsageEnabled())
      .map(([provider, limits]) => ({
        provider: provider as ActiveRateLimitProvider,
        limits
      }))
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

  protected getActiveWindowRefreshPlan(now: number): ActiveWindowRefreshPlan {
    const retryableFailures: ActiveRateLimitProvider[] = []
    for (const { provider, limits } of this.getActiveProviderState()) {
      if (
        provider === 'codex' &&
        limits?.status !== 'error' &&
        this.codexGateIsRecent(limits, now)
      ) {
        continue
      }
      if (provider === 'antigravity' && this.isAntigravityLaneBusy()) {
        continue
      }
      if (!limits || limits.status === 'idle' || limits.status === 'fetching') {
        return { kind: 'full' }
      }
      if (limits.status === 'ok' || limits.status === 'unavailable') {
        if (this.shouldSkipAutomatedFetch(provider, limits)) {
          continue
        }
        const checkedAt = this.providerCheckedAt(provider, limits)
        if (checkedAt === null || now < checkedAt || now - checkedAt >= MIN_REFETCH_MS) {
          return { kind: 'full' }
        }
        continue
      }
      // Failed startup reads remain eligible for provider-throttled activation recovery.
      if (limits.status === 'error') {
        // Respect server Retry-After rather than spending budget and prolonging 429s.
        if (this.isRetryAfterActive(limits)) {
          continue
        }
        if (this.failureRetryDue(provider, now)) {
          if (!INDIVIDUALLY_REFRESHABLE_PROVIDERS.has(provider)) {
            return { kind: 'full' }
          }
          retryableFailures.push(provider)
        }
      }
    }

    if (retryableFailures.length === 0) {
      return { kind: 'none' }
    }
    return { kind: 'providers', providers: retryableFailures }
  }

  private codexGateIsRecent(reading: ProviderRateLimits | null, now: number): boolean {
    const gate = this.lastCodexFullGate
    if (
      !gate ||
      gate.generation !== this.codexFetchGeneration ||
      !this.isSameCodexTarget(gate.target, this.codexFetchTarget) ||
      gate.reading !== reading
    ) {
      return false
    }
    const elapsed = now - gate.at
    return elapsed >= 0 && elapsed < MIN_REFETCH_MS
  }

  protected async runActiveWindowRefreshPlan(plan: ActiveWindowRefreshPlan): Promise<void> {
    if (plan.kind === 'none') {
      return
    }
    if (plan.kind === 'full') {
      // Full fetches retry failures too; restart clocks only if one can start, never for an in-flight no-op.
      const now = Date.now()
      for (const { provider, limits } of this.getActiveProviderState()) {
        if (limits?.status !== 'error' || this.shouldSkipAutomatedFetch(provider, limits)) {
          continue
        }
        const canStart =
          provider === 'antigravity' ? !this.isAntigravityLaneBusy() : !this.isFetching
        if (canStart) {
          this.lastActiveFailureRetryAtByProvider[provider] = now
        }
      }
      await this.fetchAll()
      return
    }

    const includesAntigravity = plan.providers.includes('antigravity')
    const sharedProviders = plan.providers.filter((provider) => provider !== 'antigravity')
    if (includesAntigravity && !this.isAntigravityLaneBusy()) {
      this.lastActiveFailureRetryAtByProvider.antigravity = Date.now()
      void this.fetchAntigravityOnly().catch(() => {})
    }

    // In-flight work already refreshes this data; preserve retry allowance for the next activation.
    if (sharedProviders.length === 0 || this.isFetching) {
      return
    }

    const now = Date.now()
    for (const provider of sharedProviders) {
      this.lastActiveFailureRetryAtByProvider[provider] = now
    }

    // Dedicated cycles retry failing providers without rereading healthy debounced siblings.
    if (sharedProviders.includes('claude')) {
      await this.fetchClaudeOnly()
    }
    if (sharedProviders.includes('codex')) {
      await this.fetchCodexOnly()
    }
    if (sharedProviders.includes('grok')) {
      await this.fetchGrokOnly()
    }
  }

  reconcileProviderUsage(options: { triggerRefresh?: boolean } = {}): boolean {
    return this.reconcileProviderUsageInternal(options).reEnabled
  }

  protected reconcileProviderUsageInternal(options: { triggerRefresh?: boolean } = {}): {
    reEnabled: boolean
    sharedReEnabled: boolean
    antigravityReEnabled: boolean
  } {
    const {
      nextState,
      stateChanged,
      reEnabled,
      sharedReEnabled,
      antigravityReEnabled,
      configuredOnlyChanged
    } = this.providerUsageGate.reconcileState(this.state, this.usageViewers > 0, (provider) => {
      this.activeFailureStreakByProvider[provider] = 0
      if (provider === 'antigravity') {
        this.antigravityFetchQueued = null
        this.antigravityFetchStartedAt = 0
        this.antigravityTargetUsageReads.abortAll()
        if (this.isAntigravityFetching) {
          this.antigravityInFlightAborted = true
        }
      }
    })

    if (stateChanged) {
      this.updateState(nextState)
    }
    if (
      options.triggerRefresh !== false &&
      (reEnabled || configuredOnlyChanged) &&
      this.shouldBackgroundPoll()
    ) {
      const now = Date.now()
      if (antigravityReEnabled) {
        this.triggerAntigravityLaneRefresh(now)
      }
      if (sharedReEnabled || configuredOnlyChanged) {
        if (this.isFetching) {
          if (configuredOnlyChanged || this.getActiveWindowRefreshPlan(now).kind !== 'none') {
            this.fullFetchQueued ??= { force: false }
          }
        } else if (configuredOnlyChanged) {
          void this.fetchAll().catch(() => {})
        } else {
          void this.refreshIfWatched()
        }
      }
    }
    return { reEnabled, sharedReEnabled, antigravityReEnabled }
  }

  protected shouldRefreshAntigravityNow(now: number): boolean {
    if (!this.isProviderActiveForPolling('antigravity')) {
      return false
    }
    const limits = this.state.antigravity
    if (!limits || limits.status === 'idle' || limits.status === 'fetching') {
      return true
    }
    if (limits.status === 'ok' || limits.status === 'unavailable') {
      if (this.shouldSkipAutomatedFetch('antigravity', limits)) {
        return false
      }
      const checkedAt = this.providerCheckedAt('antigravity', limits)
      return checkedAt === null || now < checkedAt || now - checkedAt >= MIN_REFETCH_MS
    }
    if (limits.status === 'error') {
      return !this.isRetryAfterActive(limits) && this.failureRetryDue('antigravity', now)
    }
    return false
  }

  // Antigravity runs on its own lane; shared-lane fullFetchQueued drains runFetchAllCycle without it.
  protected triggerAntigravityLaneRefresh(now: number): void {
    if (!this.shouldRefreshAntigravityNow(now) || this.isAntigravityLaneBusy()) {
      return
    }
    if (this.state.antigravity?.status === 'error') {
      this.lastActiveFailureRetryAtByProvider.antigravity = now
    }
    void this.fetchAntigravityOnly().catch(() => {})
  }

  protected async refreshIfWatched(): Promise<void> {
    if (!this.shouldBackgroundPoll()) {
      return
    }
    const plan = this.getActiveWindowRefreshPlan(Date.now())
    await this.runActiveWindowRefreshPlan(plan)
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
