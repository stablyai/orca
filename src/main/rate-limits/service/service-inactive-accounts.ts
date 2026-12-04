import { RateLimitServicePolling } from './service-polling'
import {
  INACTIVE_CODEX_PROBE_STAGGER_MS,
  INACTIVE_FETCH_DEBOUNCE_MS,
  STALE_THRESHOLD_MS,
  type InactiveCodexAccountInfo,
  type InactiveCodexHome
} from './service-types'
import { delayUnlessAborted } from '../../../shared/concurrency/abort-aware-delay'
import { isSameUsageSlot } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { hasKnownProvenanceChange, withoutResetWindows } from './service-result-policy'

type SwitchBackupRead = { ids: readonly string[]; isCurrent: () => boolean }
const SWITCH_BACKUP_READ_LIMIT = 2

export abstract class RateLimitServiceInactiveAccounts extends RateLimitServicePolling {
  private readonly switchBackupAttempts = {
    claude: new Map<string, number>(),
    codex: new Map<string, number>()
  }

  private switchBackups<T extends { id: string }>(
    provider: 'claude' | 'codex',
    accounts: readonly T[],
    request: SwitchBackupRead
  ): T[] {
    const cache = provider === 'claude' ? this.inactiveClaudeCache : this.inactiveCodexCache
    const attempts = this.switchBackupAttempts[provider]
    const byId = new Map(accounts.map((account) => [account.id, account]))
    for (const id of attempts.keys()) {
      if (!byId.has(id)) {
        attempts.delete(id)
      }
    }
    const now = Date.now()
    const selected: T[] = []
    for (const id of request.ids) {
      const account = byId.get(id)
      const reading = cache.get(id)
      const hasCurrentWindows =
        reading?.status === 'ok' &&
        reading.updatedAt >= now - STALE_THRESHOLD_MS &&
        [reading.session, reading.weekly, reading.monthly].some(Boolean) &&
        ![reading.session, reading.weekly, reading.monthly, reading.fableWeekly].some(
          (window) => window?.resetsAt != null && window.resetsAt <= now
        )
      if (!account || hasCurrentWindows || this.isRetryAfterActive(reading ?? null)) {
        continue
      }
      const last = attempts.get(id) ?? 0
      const before = selected.findIndex((other) => (attempts.get(other.id) ?? 0) > last)
      if (before !== -1) {
        selected.splice(before, 0, account)
        selected.length = Math.min(selected.length, SWITCH_BACKUP_READ_LIMIT)
      } else if (selected.length < SWITCH_BACKUP_READ_LIMIT) {
        selected.push(account)
      }
    }
    for (const { id } of selected) {
      attempts.set(id, now)
    }
    return selected
  }

  async fetchInactiveClaudeAccountsOnOpen(
    nativeChatPreview = false,
    request?: SwitchBackupRead
  ): Promise<void> {
    const isEnabled = (): boolean =>
      this.isClaudeOAuthUsageEnabled() &&
      (nativeChatPreview
        ? this.providerUsageGate.getPolicy('claude', false, true) !== 'disabled'
        : this.isProviderUsageEnabled('claude'))
    if (!isEnabled() || this.inactiveClaudeFetchInFlight) {
      return
    }
    if (!request && Date.now() - this.lastInactiveClaudeFetchAt < INACTIVE_FETCH_DEBOUNCE_MS) {
      return
    }
    this.pruneInactiveClaudeState()
    const roster = (this.inactiveClaudeAccountsResolver?.() ?? []).filter(
      (account) => !this.isRetryAfterActive(this.inactiveClaudeCache.get(account.id) ?? null)
    )
    const accounts = request
      ? this.switchBackups(
          'claude',
          roster.filter((a) => a.managedAuthRuntime !== 'wsl'),
          request
        )
      : roster
    if (accounts.length === 0) {
      return
    }
    const fetchGeneration = this.inactiveClaudeAccountsGeneration
    const controller = this.beginFetchCycle()
    const signal = this.claudeUsageFetchSignal(controller.signal)
    const readsByHome = this.claudeReadsByHome()
    const isCancelled = (): boolean =>
      signal.aborted ||
      fetchGeneration !== this.inactiveClaudeAccountsGeneration ||
      !isEnabled() ||
      request?.isCurrent() === false

    this.inactiveClaudeFetchInFlight = true
    for (const account of accounts) {
      this.inactiveClaudeFetching.add(account.id)
    }
    this.pushToRenderer()

    try {
      for (const account of accounts) {
        if (isCancelled()) {
          break
        }
        if (!this.isCurrentInactiveClaudeAccount(account.id)) {
          this.inactiveClaudeFetching.delete(account.id)
          this.inactiveClaudeCache.delete(account.id)
          this.pushToRenderer()
          continue
        }
        try {
          const { fetchInactiveClaudeAccountUsage } =
            await import('../providers/claude/claude-managed-account-usage')
          if (isCancelled()) {
            break
          }
          const before = this.inactiveClaudeCache.get(account.id) ?? null
          const startedAt = Date.now()
          const fresh = await fetchInactiveClaudeAccountUsage(account, {
            allowUsagePanelSupplement: this.shouldAllowClaudeUsagePanelSupplement(),
            networkProxySettings: this.networkProxySettingsResolver?.(),
            readsByHome,
            rejectedTokensByHome: this.inactiveClaudeRejectedTokens,
            signal
          })
          if (isCancelled()) {
            break
          }
          if (this.isCurrentInactiveClaudeAccount(account.id)) {
            const current = this.inactiveClaudeCache.get(account.id) ?? null
            const applied = this.applyInactiveClaudeFetch(fresh, before, current, startedAt)
            this.inactiveClaudeCache.set(account.id, applied)
            if (applied !== current && applied.usageMetadata?.readingAccount?.runtime === 'host') {
              this.notifySwitchUsage('claude')
            }
          } else {
            this.inactiveClaudeCache.delete(account.id)
          }
        } catch {
          // Isolate each account's Keychain/network failure so siblings continue.
        }
        this.inactiveClaudeFetching.delete(account.id)
        this.pushToRenderer()
      }

      if (!request && !isCancelled()) {
        this.lastInactiveClaudeFetchAt = Date.now()
      }
    } finally {
      if (this.inactiveClaudeFetching.size > 0) {
        this.inactiveClaudeFetching.clear()
        this.pushToRenderer()
      }
      this.inactiveClaudeFetchInFlight = false
      this.finishFetchCycle(controller)
    }
  }

  private applyInactiveClaudeFetch(
    fresh: ProviderRateLimits,
    before: ProviderRateLimits | null,
    current: ProviderRateLimits | null,
    startedAt: number
  ): ProviderRateLimits {
    if (!current || current === before) {
      return this.applyStalePolicy(fresh, before)
    }
    const liveAccount = current.usageMetadata?.readingAccount
    const fetchedAccount = fresh.usageMetadata?.readingAccount
    if (
      fresh.status !== 'ok' ||
      current.status !== 'ok' ||
      current.usageMetadata?.source !== 'live-session' ||
      hasKnownProvenanceChange(current, fresh) ||
      (liveAccount && fetchedAccount && !isSameUsageSlot(liveAccount, fetchedAccount))
    ) {
      return current
    }
    // Completion does not timestamp the provider's sample. A reused reading can be older still.
    const fetchedObservedAt = Math.min(startedAt, fresh.updatedAt)
    if (current.updatedAt < fetchedObservedAt) {
      return this.applyStalePolicy(fresh, before)
    }
    const live = withoutResetWindows(current, Date.now())
    // Native receipts only observe session/weekly. The shared merge distinguishes those changes
    // from inherited windows and retains fetched-only fields such as Fable and the plan.
    return this.applyFetchAlongsideLive(
      {
        ...fresh,
        fableWeekly: fresh.fableWeekly === undefined ? live.fableWeekly : fresh.fableWeekly,
        planType: fresh.planType === undefined ? live.planType : fresh.planType,
        usageMetadata: {
          authProvenance: live.usageMetadata?.authProvenance,
          ...fresh.usageMetadata
        }
      },
      before,
      live
    )
  }

  async fetchInactiveCodexAccountsOnOpen(request?: SwitchBackupRead): Promise<void> {
    if (!this.isProviderUsageEnabled('codex')) {
      return
    }
    if (!request && Date.now() - this.lastInactiveCodexFetchAt < INACTIVE_FETCH_DEBOUNCE_MS) {
      return
    }
    this.pruneInactiveCodexState()
    if (this.inactiveCodexFetchInFlight) {
      return
    }
    const roster = this.inactiveCodexAccountsResolver?.() ?? []
    const accounts = request
      ? this.switchBackups(
          'codex',
          roster.filter((a) => a.readingAccount?.runtime === 'host'),
          request
        )
      : roster
    if (accounts.length === 0) {
      return
    }
    // Switching can activate a previewed account mid-fetch; ignore its stale preview result.
    const fetchGeneration = this.inactiveCodexAccountsGeneration
    const controller = this.beginFetchCycle()
    const signal = this.providerUsageFetchSignal('codex', controller.signal)
    const isCancelled = (): boolean =>
      signal.aborted ||
      fetchGeneration !== this.inactiveCodexAccountsGeneration ||
      request?.isCurrent() === false
    this.inactiveCodexFetchInFlight = true

    let staggerNextProbe = false
    const concurrentReads: Promise<void>[] = []
    try {
      for (const account of accounts) {
        if (isCancelled()) {
          break
        }
        if (staggerNextProbe) {
          await delayUnlessAborted(INACTIVE_CODEX_PROBE_STAGGER_MS, signal)
          if (isCancelled()) {
            break
          }
        }
        if (!this.isCurrentInactiveCodexAccount(account.id)) {
          this.inactiveCodexCache.delete(account.id)
          this.pushToRenderer()
          continue
        }
        const home = await account.resolveHome()
        if (isCancelled()) {
          break
        }
        if (home.kind === 'skip' || !this.isCurrentInactiveCodexAccount(account.id)) {
          continue
        }
        const read = this.readInactiveCodexAccount(account, home, isCancelled, signal)
        // HTTP-only reads start no app-server, so they run beside the probes instead of delaying them.
        if (home.backendUsageOnly) {
          concurrentReads.push(read)
          continue
        }
        staggerNextProbe = true
        await read
      }
    } finally {
      await Promise.all(concurrentReads)
      this.inactiveCodexFetchInFlight = false
      this.finishFetchCycle(controller)
    }
    if (!request && !isCancelled()) {
      this.lastInactiveCodexFetchAt = Date.now()
    }
  }

  private async readInactiveCodexAccount(
    account: InactiveCodexAccountInfo,
    home: Extract<InactiveCodexHome, { kind: 'ready' }>,
    isCancelled: () => boolean,
    signal: AbortSignal
  ): Promise<void> {
    this.inactiveCodexFetching.add(account.id)
    this.pushToRenderer()
    try {
      const { fetchCodexRateLimits } = await import('../providers/codex/codex-fetcher')
      if (isCancelled()) {
        return
      }
      // Read the managed home directly; do not materialize credentials in the shared runtime.
      const fresh = await fetchCodexRateLimits({
        codexHomePath: home.managedHomePath,
        readingAccount: account.readingAccount,
        backendUsageOnly: home.backendUsageOnly,
        networkProxySettings: this.networkProxySettingsResolver?.(),
        signal
      })
      if (isCancelled()) {
        return
      }
      if (!this.isCurrentInactiveCodexAccount(account.id)) {
        this.inactiveCodexCache.delete(account.id)
        return
      }
      const cached = this.inactiveCodexCache.get(account.id) ?? null
      const applied = this.applyStalePolicy(fresh, cached)
      this.inactiveCodexCache.set(account.id, applied)
      if (applied !== cached && applied.usageMetadata?.readingAccount?.runtime === 'host') {
        this.notifySwitchUsage('codex')
      }
    } catch {
      // Isolate per-account failures so sibling previews continue.
    } finally {
      this.inactiveCodexFetching.delete(account.id)
      this.pushToRenderer()
    }
  }

  /** Unselected accounts on the selected login's home (System default, legacy accounts) reuse its reading. */
  private claudeReadsByHome(): Map<string, Promise<ProviderRateLimits>> {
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

  protected isCurrentInactiveClaudeAccount(accountId: string): boolean {
    return (this.inactiveClaudeAccountsResolver?.() ?? []).some(
      (account) => account.id === accountId
    )
  }

  protected isCurrentInactiveCodexAccount(accountId: string): boolean {
    return (this.inactiveCodexAccountsResolver?.() ?? []).some(
      (account) => account.id === accountId
    )
  }

  protected pruneInactiveClaudeState(): void {
    const currentIds = new Set(
      (this.inactiveClaudeAccountsResolver?.() ?? []).map((account) => account.id)
    )
    for (const accountId of this.inactiveClaudeCache.keys()) {
      if (!currentIds.has(accountId)) {
        this.inactiveClaudeCache.delete(accountId)
      }
    }
    for (const accountId of this.inactiveClaudeFetching) {
      if (!currentIds.has(accountId)) {
        this.inactiveClaudeFetching.delete(accountId)
      }
    }
  }

  protected pruneInactiveCodexState(): void {
    const currentIds = new Set(
      (this.inactiveCodexAccountsResolver?.() ?? []).map((account) => account.id)
    )
    for (const accountId of this.inactiveCodexCache.keys()) {
      if (!currentIds.has(accountId)) {
        this.inactiveCodexCache.delete(accountId)
      }
    }
    for (const accountId of this.inactiveCodexFetching) {
      if (!currentIds.has(accountId)) {
        this.inactiveCodexFetching.delete(accountId)
      }
    }
  }

  evictInactiveCodexCache(accountId: string): void {
    // Clear one account without invalidating sibling fetches/results.
    this.inactiveCodexCache.delete(accountId)
    this.inactiveCodexFetching.delete(accountId)
    this.pushToRenderer()
  }
}
