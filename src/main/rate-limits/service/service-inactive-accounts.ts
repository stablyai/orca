import { RateLimitServicePolling } from './service-polling'
import {
  INACTIVE_CODEX_PROBE_STAGGER_MS,
  INACTIVE_FETCH_DEBOUNCE_MS,
  type InactiveCodexAccountInfo,
  type InactiveCodexHome,
  type SwitchAccountCheckResult
} from './service-types'
import { runSwitchAccountCheck } from './service-switch-account-check'
import { delayUnlessAborted } from '../../../shared/concurrency/abort-aware-delay'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'

export abstract class RateLimitServiceInactiveAccounts extends RateLimitServicePolling {
  protected abstract claudeReadsByHome(): Map<string, Promise<ProviderRateLimits>>

  fetchInactiveClaudeAccountsOnOpen(nativeChatPreview = false, force = false): Promise<void> {
    return this.joinInactiveFetch('claude', () =>
      this.readInactiveClaudeAccounts(nativeChatPreview, force)
    )
  }

  private async readInactiveClaudeAccounts(
    nativeChatPreview: boolean,
    force: boolean
  ): Promise<void> {
    const isEnabled = (): boolean =>
      this.isClaudeOAuthUsageEnabled() &&
      (nativeChatPreview
        ? this.providerUsageGate.getPolicy('claude', false, true) !== 'disabled'
        : this.isProviderUsageEnabled('claude'))
    if (!isEnabled()) {
      return
    }
    if (!force && Date.now() - this.lastInactiveClaudeFetchAt < INACTIVE_FETCH_DEBOUNCE_MS) {
      return
    }
    this.pruneInactiveClaudeState()
    const accounts = (this.inactiveClaudeAccountsResolver?.() ?? []).filter(
      (account) => !this.isRetryAfterActive(this.inactiveClaudeCache.get(account.id) ?? null)
    )
    if (accounts.length === 0) {
      return
    }
    const fetchGeneration = this.inactiveClaudeAccountsGeneration
    const controller = this.beginFetchCycle()
    const signal = this.claudeUsageFetchSignal(controller.signal)
    const readsByHome = this.claudeReadsByHome()
    const isCancelled = (): boolean =>
      signal.aborted || fetchGeneration !== this.inactiveClaudeAccountsGeneration || !isEnabled()

    accounts.forEach(({ id }) => this.inactiveClaudeFetching.add(id))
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
            const applied = this.mergeInactiveClaudeFetch(fresh, before, current, startedAt)
            this.inactiveClaudeCache.set(account.id, applied)
          } else {
            this.inactiveClaudeCache.delete(account.id)
          }
        } catch {
          // Isolate each account's Keychain/network failure so siblings continue.
        }
        this.inactiveClaudeFetching.delete(account.id)
        this.pushToRenderer()
      }

      if (!isCancelled()) {
        this.lastInactiveClaudeFetchAt = Date.now()
      }
    } finally {
      if (this.inactiveClaudeFetching.size > 0) {
        this.inactiveClaudeFetching.clear()
        this.pushToRenderer()
      }
      this.finishFetchCycle(controller)
    }
  }

  fetchInactiveCodexAccountsOnOpen(force = false): Promise<void> {
    return this.joinInactiveFetch('codex', () => this.readInactiveCodexAccounts(force))
  }

  private async readInactiveCodexAccounts(force: boolean): Promise<void> {
    if (!this.isProviderUsageEnabled('codex')) {
      return
    }
    if (!force && Date.now() - this.lastInactiveCodexFetchAt < INACTIVE_FETCH_DEBOUNCE_MS) {
      return
    }
    this.pruneInactiveCodexState()
    const accounts = (this.inactiveCodexAccountsResolver?.() ?? []).filter(
      (account) => !this.isRetryAfterActive(this.inactiveCodexCache.get(account.id) ?? null)
    )
    if (accounts.length === 0) {
      return
    }
    // Switching can activate a previewed account mid-fetch; ignore its stale preview result.
    const fetchGeneration = this.inactiveCodexAccountsGeneration
    const controller = this.beginFetchCycle()
    const signal = this.providerUsageFetchSignal('codex', controller.signal)
    const isCancelled = (): boolean =>
      signal.aborted || fetchGeneration !== this.inactiveCodexAccountsGeneration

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
      this.finishFetchCycle(controller)
    }
    if (!isCancelled()) {
      this.lastInactiveCodexFetchAt = Date.now()
    }
  }

  private async fetchCodexForHome(
    account: InactiveCodexAccountInfo,
    home: Extract<InactiveCodexHome, { kind: 'ready' }>,
    signal: AbortSignal,
    backendUsageOnly = false
  ): Promise<ProviderRateLimits | null> {
    const { fetchCodexRateLimits } = await import('../providers/codex/codex-fetcher')
    if (signal.aborted) {
      return null
    }
    return fetchCodexRateLimits({
      codexHomePath: home.managedHomePath,
      readingAccount: account.readingAccount,
      ...(backendUsageOnly ? { backendUsageOnly: true } : {}),
      networkProxySettings: this.networkProxySettingsResolver?.(),
      signal
    })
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
      // Read the managed home directly; do not materialize credentials in the shared runtime.
      const fresh = await this.fetchCodexForHome(account, home, signal, home.backendUsageOnly)
      if (!fresh || isCancelled()) {
        return
      }
      if (!this.isCurrentInactiveCodexAccount(account.id)) {
        this.inactiveCodexCache.delete(account.id)
        return
      }
      const cached = this.inactiveCodexCache.get(account.id) ?? null
      const applied = this.applyStalePolicy(fresh, cached)
      this.inactiveCodexCache.set(account.id, applied)
    } catch {
      // Isolate per-account failures so sibling previews continue.
    } finally {
      this.inactiveCodexFetching.delete(account.id)
      this.pushToRenderer()
    }
  }

  evictInactiveClaudeCache(accountId: string): void {
    this.inactiveClaudeAccountsGeneration += 1
    this.inactiveClaudeCache.delete(accountId)
    this.inactiveClaudeFetching.delete(accountId)
    this.switchAccountChecks.delete(`claude:${accountId}`)
    this.pushToRenderer()
  }

  protected pruneInactiveClaudeState(): void {
    this.pruneInactiveMap(
      this.inactiveClaudeAccountsResolver?.(),
      this.inactiveClaudeCache,
      this.inactiveClaudeFetching
    )
  }

  protected pruneInactiveCodexState(): void {
    this.pruneInactiveMap(
      this.inactiveCodexAccountsResolver?.(),
      this.inactiveCodexCache,
      this.inactiveCodexFetching
    )
  }

  evictInactiveCodexCache(accountId: string): void {
    // Clear one account without invalidating sibling fetches/results.
    this.inactiveCodexCache.delete(accountId)
    this.inactiveCodexFetching.delete(accountId)
    this.switchAccountChecks.delete(`codex:${accountId}`)
    this.pushToRenderer()
  }

  /** Lazy per-candidate login check before an automatic switch, deduped and capped per 30 min. */
  verifyAccountForSwitch(
    provider: 'claude' | 'codex',
    accountId: string,
    lastAuthenticatedAt = 0
  ): Promise<SwitchAccountCheckResult> {
    const cache = (p: 'claude' | 'codex') =>
      p === 'claude' ? this.inactiveClaudeCache : this.inactiveCodexCache
    return runSwitchAccountCheck(
      {
        checks: this.switchAccountChecks,
        isEnabled: (p) =>
          p === 'claude'
            ? this.isClaudeOAuthUsageEnabled() && this.isProviderUsageEnabled('claude')
            : this.isProviderUsageEnabled('codex'),
        isRetryAfterActive: (p, id) => this.isRetryAfterActive(cache(p).get(id) ?? null),
        findClaudeAccount: (id) => this.inactiveClaudeAccountsResolver?.().find((a) => a.id === id),
        findCodexAccount: (id) => this.inactiveCodexAccountsResolver?.().find((a) => a.id === id),
        beginCycle: (p) => {
          const controller = this.beginFetchCycle()
          const s = controller.signal
          const signal =
            p === 'claude'
              ? this.claudeUsageFetchSignal(s)
              : this.providerUsageFetchSignal('codex', s)
          return { controller, signal }
        },
        finishCycle: (c) => this.finishFetchCycle(c),
        setFetching: (p, id, active) => {
          const set = p === 'claude' ? this.inactiveClaudeFetching : this.inactiveCodexFetching
          if (active ? (set.add(id), true) : set.delete(id)) {
            this.pushToRenderer()
          }
        },
        claudeReadContext: () => ({
          allowUsagePanelSupplement: this.shouldAllowClaudeUsagePanelSupplement(),
          networkProxySettings: this.networkProxySettingsResolver?.(),
          readsByHome: this.claudeReadsByHome(),
          rejectedTokensByHome: this.inactiveClaudeRejectedTokens
        }),
        networkProxySettings: () => this.networkProxySettingsResolver?.(),
        getCachedClaude: (id) => this.inactiveClaudeCache.get(id) ?? null,
        applyClaudeReading: (id, fresh, before, startedAt) => {
          if (this.isCurrentInactiveClaudeAccount(id)) {
            const cur = this.inactiveClaudeCache.get(id) ?? null
            this.inactiveClaudeCache.set(
              id,
              this.mergeInactiveClaudeFetch(fresh, before, cur, startedAt)
            )
          }
        },
        applyCodexReading: (id, fresh) => {
          if (this.isCurrentInactiveCodexAccount(id)) {
            this.inactiveCodexCache.set(
              id,
              this.applyStalePolicy(fresh, this.inactiveCodexCache.get(id) ?? null)
            )
          }
        },
        fetchCodexForHome: (account, home, signal) => this.fetchCodexForHome(account, home, signal)
      },
      provider,
      accountId,
      lastAuthenticatedAt
    )
  }
}
