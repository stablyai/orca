import { RateLimitServiceInactiveAccounts } from './service-inactive-accounts'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import { indexAccountUsageObservations } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import {
  normalizeCodexAccountSelectionTarget,
  type CodexAccountSelectionTarget
} from '../../../shared/agent-accounts/codex/codex-selection-lane'
import {
  normalizeClaudeAccountSelectionTarget,
  type ClaudeAccountSelectionTarget
} from '../../claude-accounts/selection/runtime-selection'
import type {
  ProviderRateLimits,
  RateLimitRuntimeTarget,
  RateLimitState,
  RuntimeTargetUsageProvider,
  CodexRateLimitResetResult
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'

export abstract class RateLimitServiceAccountRefresh extends RateLimitServiceInactiveAccounts {
  /** Unselected accounts on the selected login's home (System default, legacy accounts) reuse its reading. */
  protected claudeReadsByHome(): Map<string, Promise<ProviderRateLimits>> {
    const reads = new Map<string, Promise<ProviderRateLimits>>()
    const active = this.state.claude
    const home = this.usageReadingAccounts.claude?.home
    // Why idle only: a running refresh keeps the old reading in state until it lands.
    if (!this.isFetching && home && (active?.status === 'ok' || active?.status === 'error')) {
      reads.set(home, Promise.resolve(active))
    }
    return reads
  }

  evictInactiveClaudeCache(accountId: string): void {
    this.inactiveClaudeAccountsGeneration += 1
    this.inactiveClaudeCache.delete(accountId)
    this.inactiveClaudeFetching.delete(accountId)
    this.pushToRenderer()
  }

  evictInactiveCodexCache(accountId: string): void {
    // Clear one account without invalidating sibling fetches/results.
    this.inactiveCodexCache.delete(accountId)
    this.inactiveCodexFetching.delete(accountId)
    this.pushToRenderer()
  }

  async refresh(
    displayedAccounts: readonly RuntimeTargetUsageProvider[] = []
  ): Promise<RateLimitState> {
    // User refresh must bypass recent poll/focus throttles.
    const refreshClaude =
      displayedAccounts.includes('claude') && !this.isProviderUsageEnabled('claude')
    const refreshCodex =
      displayedAccounts.includes('codex') && !this.isProviderUsageEnabled('codex')
    await Promise.all([
      this.fetchAll({ force: true }),
      refreshClaude && this.fetchClaudeOnly({ force: true, allowDisabled: true }),
      refreshCodex && this.fetchCodexOnly({ force: true, allowDisabled: true })
    ])
    return this.getState()
  }

  async refreshIfStale(): Promise<RateLimitState> {
    // Reconnecting mobile needs fresh data, but subscription replay must not force redundant fetches.
    const plan = this.getActiveWindowRefreshPlan(Date.now())
    await this.runActiveWindowRefreshPlan(plan)
    return this.getState()
  }

  /** The home and auth provenance the selected host-runtime reading was taken under. */
  usageReadingAccount(provider: 'claude' | 'codex'): { home: string; provenance: string } | null {
    return this.usageReadingAccounts[provider] ?? null
  }

  /** One provider's applied reading, without the snapshot work `getState` does. */
  usageReading(provider: 'claude' | 'codex'): ProviderRateLimits | null {
    const current = this.state[provider]
    return current === providerDisabledUsageSnapshot(provider)
      ? this.providerUsageGate.peekSuspendedReading(provider)
      : current
  }

  /** Account recovery uses only attributed data already in memory. */
  cachedAccountUsage(provider: 'claude' | 'codex', forSwitch = false) {
    if (!forSwitch && !this.isProviderUsageEnabled(provider)) {
      return indexAccountUsageObservations<ProviderRateLimits>(null, [])
    }
    const inactive = provider === 'claude' ? this.inactiveClaudeCache : this.inactiveCodexCache
    return indexAccountUsageObservations(
      this.usageReading(provider),
      [...inactive].map(([accountId, rateLimits]) => ({ accountId, rateLimits }))
    )
  }

  /** When an automatic read of each provider was last admitted, and which account's reading
   *  source the service held then; it counts only for that account. */
  private readonly automaticReadingAt: Partial<
    Record<
      'claude' | 'codex',
      { at: number; source: { home: string; provenance: string } | undefined }
    >
  > = {}

  /** An automatic, non-forced read of one provider's selected account. It waits out Retry-After
   *  and the failure backoff the poller keeps; with `notWithinMs` it also waits while a reading
   *  or an admitted automatic read of that account is that recent, however many callers ask.
   *  Returns whether it started a read. */
  requestUsageReading(
    provider: 'claude' | 'codex',
    options: { notWithinMs?: number } = {}
  ): boolean {
    if (provider === 'claude' && !this.isClaudeOAuthUsageEnabled()) {
      return false
    }
    const limits = this.usageReading(provider)
    const now = Date.now()
    if (this.isFetching || this.isRetryAfterActive(limits)) {
      return false
    }
    if (limits?.status === 'error' && !this.failureRetryDue(provider, now)) {
      return false
    }
    if (options.notWithinMs !== undefined) {
      const checkedAt = limits?.status === 'ok' ? this.providerCheckedAt(provider, limits) : null
      const admitted = this.automaticReadingAt[provider]
      // After a switch, another account's read says nothing about this one.
      const sameAccount = admitted?.source === this.usageReadingAccounts[provider]
      const last = Math.max(
        (sameAccount && admitted?.at) || Number.NEGATIVE_INFINITY,
        checkedAt ?? Number.NEGATIVE_INFINITY
      )
      if (now - last < options.notWithinMs) {
        return false
      }
    }
    this.automaticReadingAt[provider] = { at: now, source: this.usageReadingAccounts[provider] }
    // Starts the failure clock as the poller's own retries do.
    this.lastActiveFailureRetryAtByProvider[provider] = now
    // Existing native chats recovering from a quota hold still need reads even if their TUI is disabled.
    void (
      provider === 'claude'
        ? this.fetchClaudeOnly({ allowDisabled: true })
        : this.fetchCodexOnly({ allowDisabled: true })
    ).catch(() => {})
    return true
  }

  private async refreshAndRead(fetch: Promise<void>): Promise<RateLimitState> {
    await fetch
    return this.getState()
  }

  refreshGrok = (): Promise<RateLimitState> =>
    this.refreshAndRead(this.fetchGrokOnly({ force: true }))
  refreshCursor = (): Promise<RateLimitState> =>
    this.refreshAndRead(this.fetchCursorOnly({ force: true }))
  refreshCopilot = (): Promise<RateLimitState> =>
    this.refreshAndRead(this.fetchCopilotOnly({ force: true }))
  refreshOpenCodeGo = (): Promise<RateLimitState> =>
    this.refreshAndRead(this.fetchOpenCodeGoOnly({ force: true }))
  refreshZcode = (): Promise<RateLimitState> =>
    this.refreshAndRead(this.fetchZcodeOnly({ force: true }))
  refreshAntigravity = (options?: { allowDisabled?: boolean }): Promise<RateLimitState> =>
    this.refreshAndRead(
      this.fetchAntigravityOnly({ force: true, allowDisabled: options?.allowDisabled ?? true })
    )

  private pendingOrDisabledSnapshot(
    provider: 'opencode-go' | 'minimax' | 'zcode'
  ): ProviderRateLimits {
    return this.isProviderUsageEnabled(provider)
      ? this.withFetchingStatus(null, provider)
      : providerDisabledUsageSnapshot(provider)
  }

  invalidateOpenCodeGoCredentialState(options: { apiKeyCleared?: boolean } = {}): void {
    this.providerUsageGate.clearConfiguredOnlySkipped('opencode-go')
    this.providerUsageGate.clearSuspendedReading('opencode-go')
    this.opencodeFetchGeneration += 1
    // Store/env keys survive cookie changes; only clearing the saved override hides its presence.
    if (options.apiKeyCleared) {
      this.openCodeGoApiKeyConfigured = false
    }
    // Invalidate visible and in-flight usage when credentials change.
    this.updateState({ ...this.state, opencodeGo: this.pendingOrDisabledSnapshot('opencode-go') })
  }

  invalidateMiniMaxCredentialState(): void {
    this.providerUsageGate.clearSuspendedReading('minimax')
    this.minimaxFetchGeneration += 1
    // Clear before an old-cookie fetch can return.
    this.updateState({ ...this.state, minimax: this.pendingOrDisabledSnapshot('minimax') })
  }

  invalidateZcodeCredentialState(): void {
    this.providerUsageGate.clearConfiguredOnlySkipped('zcode')
    this.providerUsageGate.clearSuspendedReading('zcode')
    this.zcodeFetchGeneration += 1
    // Clear before an old-key fetch can return.
    this.updateState({ ...this.state, zcode: this.pendingOrDisabledSnapshot('zcode') })
  }

  async refreshForCodexAccountChange(
    outgoingAccountId?: string | null,
    target?: CodexAccountSelectionTarget
  ): Promise<RateLimitState> {
    const nextTarget = normalizeCodexAccountSelectionTarget(target)
    // Weekly-only and monthly-only plans still need outgoing switcher snapshots.
    if (
      outgoingAccountId &&
      this.state.codex &&
      this.hasOutgoingAccountUsage('codex', outgoingAccountId) &&
      this.isSameCodexTarget(this.codexFetchTarget, nextTarget)
    ) {
      this.inactiveCodexCache.set(outgoingAccountId, this.state.codex)
    }
    this.codexFetchTarget = nextTarget
    this.codexFetchGeneration += 1
    this.activeFailureStreakByProvider.codex = 0
    this.usageReadingAccounts.codex = undefined
    this.providerUsageGate.clearSuspendedReading('codex')
    this.inactiveCodexAccountsGeneration += 1
    this.pruneInactiveCodexState()
    if (!this.isProviderUsageEnabled('codex')) {
      this.updateState({ ...this.state, codex: providerDisabledUsageSnapshot('codex') })
      return this.getState()
    }
    // Preserve inactive debounce: probing every live credential home on each switch risks rotating tokens.
    // Clear active usage immediately so outgoing figures cannot appear under the new account.
    this.updateState({ ...this.state, codex: this.withFetchingStatus(null, 'codex') })
    await this.fetchCodexOnly({ force: true })
    return this.getState()
  }

  async refreshCodexForTarget(
    target?: CodexAccountSelectionTarget,
    explicit = false
  ): Promise<RateLimitState> {
    const nextTarget = normalizeCodexAccountSelectionTarget(target)
    const targetChanged = !this.isSameCodexTarget(this.codexFetchTarget, nextTarget)
    this.codexFetchTarget = nextTarget
    this.codexFetchGeneration += 1
    this.activeFailureStreakByProvider.codex = 0
    if (targetChanged) {
      this.usageReadingAccounts.codex = undefined
    }
    this.providerUsageGate.clearSuspendedReading('codex')
    if (!explicit && !this.isProviderUsageEnabled('codex')) {
      this.updateState({ ...this.state, codex: providerDisabledUsageSnapshot('codex') })
      return this.getState()
    }
    this.updateState({
      ...this.state,
      codex: this.withFetchingStatus(targetChanged ? null : this.state.codex, 'codex')
    })
    await this.fetchCodexOnly({ force: true, allowDisabled: explicit })
    return this.getState()
  }

  async consumeCodexRateLimitResetCredit(options: {
    idempotencyKey: string
    target: RateLimitRuntimeTarget
    codexHomePath: string | null
  }): Promise<CodexRateLimitResetResult> {
    const codexTarget = normalizeCodexAccountSelectionTarget(options.target)
    const codexHomePath = options.codexHomePath
    const scopedStateBeforeReset = await this.getState()
    const missingWslCodexHome = codexHomePath
      ? null
      : this.getMissingWslCodexHomeResult(codexTarget)
    if (missingWslCodexHome) {
      if (this.isSameCodexTarget(this.codexFetchTarget, codexTarget)) {
        await this.fetchCodexOnly({ force: true })
      }
      throw new Error(missingWslCodexHome.error ?? 'Codex home unavailable')
    }
    try {
      const { consumeCodexRateLimitResetCredit } = await import('../providers/codex/codex-fetcher')
      const outcome = await consumeCodexRateLimitResetCredit({
        codexHomePath,
        idempotencyKey: options.idempotencyKey
      })
      const state = await this.fetchCodexResetResultState(
        codexTarget,
        codexHomePath,
        scopedStateBeforeReset,
        outcome
      )
      return { outcome, state }
    } catch (error) {
      if (this.isSameCodexTarget(this.codexFetchTarget, codexTarget)) {
        await this.fetchCodexOnly({ force: true })
      }
      throw error
    }
  }

  async refreshForClaudeAccountChange(
    outgoingAccountId?: string | null,
    target?: ClaudeAccountSelectionTarget
  ): Promise<RateLimitState> {
    const nextTarget = normalizeClaudeAccountSelectionTarget(target)
    // Seed outgoing switcher data before clearing; a weekly-only kept snapshot still counts.
    if (
      outgoingAccountId &&
      this.state.claude &&
      this.hasOutgoingAccountUsage('claude', outgoingAccountId) &&
      this.isSameClaudeTarget(this.claudeFetchTarget, nextTarget)
    ) {
      this.inactiveClaudeCache.set(outgoingAccountId, this.state.claude)
    }
    this.claudeFetchTarget = nextTarget
    this.inactiveClaudeAccountsGeneration += 1
    this.pruneInactiveClaudeState()
    this.claudeFetchGeneration += 1
    this.lastClaudeCheckCompletedAt = null
    this.activeFailureStreakByProvider.claude = 0
    this.providerUsageGate.clearSuspendedReading('claude')
    // Outgoing statusline posts must not land on the incoming account during the switch.
    this.lastClaudeAuthSnapshot = null
    this.liveClaudeUsage = null
    this.usageReadingAccounts.claude = undefined
    this.lastInactiveClaudeFetchAt = 0
    if (!this.isProviderUsageEnabled('claude')) {
      this.updateState({ ...this.state, claude: providerDisabledUsageSnapshot('claude') })
      return this.getState()
    }
    this.updateState({ ...this.state, claude: this.withFetchingStatus(null, 'claude') })
    await this.fetchClaudeOnly({ force: true })
    return this.getState()
  }

  async refreshClaudeForTarget(
    target?: ClaudeAccountSelectionTarget,
    explicit = false
  ): Promise<RateLimitState> {
    const nextTarget = normalizeClaudeAccountSelectionTarget(target)
    const targetChanged = !this.isSameClaudeTarget(this.claudeFetchTarget, nextTarget)
    this.claudeFetchTarget = nextTarget
    this.claudeFetchGeneration += 1
    this.lastClaudeCheckCompletedAt = null
    this.activeFailureStreakByProvider.claude = 0
    this.providerUsageGate.clearSuspendedReading('claude')
    if (targetChanged) {
      // Outgoing target posts must not land on the incoming target during the switch.
      this.lastClaudeAuthSnapshot = null
      this.liveClaudeUsage = null
      this.usageReadingAccounts.claude = undefined
    }
    if (!explicit && !this.isProviderUsageEnabled('claude')) {
      this.updateState({ ...this.state, claude: providerDisabledUsageSnapshot('claude') })
      return this.getState()
    }
    this.updateState({
      ...this.state,
      claude: this.withFetchingStatus(targetChanged ? null : this.state.claude, 'claude')
    })
    await this.fetchClaudeOnly({ force: true, allowDisabled: explicit })
    return this.getState()
  }
}
