import { RateLimitServiceFetchQueue } from './service-fetch-queue'
import { hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { getManagedDataAccountService } from '../../managed-data-accounts/service'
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
  private detachDevinSelection: (() => void) | undefined
  private lastDevinAccountId: string | null | undefined

  protected watchDevinAccountSelection(): void {
    if (this.detachDevinSelection || !hasAppEnvironment()) {
      return
    }
    const accounts = getManagedDataAccountService()
    const selection = () => {
      try {
        return accounts.list('devin').activeAccountId
      } catch {
        return undefined
      }
    }
    const invalidateDevinReading = (): boolean => {
      const next = selection()
      if (next === this.lastDevinAccountId) {
        return false
      }
      this.lastDevinAccountId = next
      this.devinFetchGeneration += 1
      this.abortProviderUsage('devin')
      this.providerUsageGate.clearSuspendedReading('devin')
      const enabled = this.isProviderUsageEnabled('devin')
      this.updateState({
        ...this.state,
        devin: enabled ? null : providerDisabledUsageSnapshot('devin')
      })
      return enabled
    }

    // Reconcile retained quota without bypassing the startup refresh policy.
    invalidateDevinReading()
    this.detachDevinSelection = accounts.onChanged(() => {
      if (!invalidateDevinReading()) {
        return
      }
      if (this.isFetching) {
        this.fullFetchQueued ??= { force: false }
      } else if (this.shouldBackgroundPoll()) {
        void this.refreshIfWatched()
      }
    })
  }

  protected stopDevinAccountSelection(): void {
    this.detachDevinSelection?.()
    this.detachDevinSelection = undefined
  }

  setPollingInterval(ms: number): void {
    this.pollInterval = normalizePollingInterval(ms)
    if (this.timer) {
      this.stopTimer()
      this.startTimer()
    }
  }

  protected startTimer(): void {
    this.stopTimer()
    this.timer = setInterval(() => {
      if (!this.shouldBackgroundPoll()) {
        return
      }
      void this.fetchAll()
    }, this.pollInterval)
  }

  protected stopTimer(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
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
      'opencode-go': this.state.opencodeGo,
      kimi: this.state.kimi,
      minimax: this.state.minimax,
      grok: this.state.grok,
      antigravity: this.state.antigravity,
      cursor: this.state.cursor,
      zcode: this.state.zcode,
      muse: this.state.muse,
      devin: this.state.devin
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
      if (provider === 'antigravity' && this.isAntigravityFetching) {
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
        const canStart = provider === 'antigravity' ? !this.isAntigravityFetching : !this.isFetching
        if (canStart) {
          this.lastActiveFailureRetryAtByProvider[provider] = now
        }
      }
      await this.fetchAll()
      return
    }

    const includesAntigravity = plan.providers.includes('antigravity')
    const sharedProviders = plan.providers.filter((provider) => provider !== 'antigravity')
    if (includesAntigravity && !this.isAntigravityFetching) {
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

  protected async refreshIfWatched(): Promise<void> {
    if (!this.shouldBackgroundPoll()) {
      return
    }
    const plan = this.getActiveWindowRefreshPlan(Date.now())
    await this.runActiveWindowRefreshPlan(plan)
  }
}
