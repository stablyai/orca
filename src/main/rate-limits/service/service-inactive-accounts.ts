import { RateLimitServicePolling } from './service-polling'
import {
  INACTIVE_CODEX_PROBE_STAGGER_MS,
  INACTIVE_FETCH_DEBOUNCE_MS,
  type InactiveCodexAccountInfo,
  type InactiveCodexHome,
  type SwitchAccountCheckResult
} from './service-types'
import { startInactiveAntigravityFetch } from './service-inactive-antigravity'
import { verifySingleInactiveAntigravityAccount } from './service-inactive-antigravity-verify'
import {
  peekSwitchAccountCheck,
  runSwitchAccountCheck,
  type SwitchAccountCheckProvider
} from './service-switch-account-check'
import { runInactiveClaudeAccountsCoordinator } from './service-inactive-claude-fetch'
import { delayUnlessAborted } from '../../../shared/concurrency/abort-aware-delay'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'

export abstract class RateLimitServiceInactiveAccounts extends RateLimitServicePolling {
  protected abstract claudeReadsByHome(): Map<string, Promise<ProviderRateLimits>>

  async fetchInactiveClaudeAccountsOnOpen(nativeChatPreview = false, force = false): Promise<void> {
    await runInactiveClaudeAccountsCoordinator(
      {
        isEnabled: (preview) =>
          this.isClaudeOAuthUsageEnabled() &&
          (preview
            ? this.providerUsageGate.getPolicy('claude', false, true) !== 'disabled'
            : this.isProviderUsageEnabled('claude')),
        isStopped: () => this.publicationStopped,
        getLastFetchAt: () => this.lastInactiveClaudeFetchAt,
        setLastFetchAt: (at) => {
          this.lastInactiveClaudeFetchAt = at
        },
        pruneState: () => this.pruneInactiveClaudeState(),
        resolveAccounts: () => this.inactiveClaudeAccountsResolver?.() ?? [],
        isCurrentAccount: (id) => this.isCurrentInactiveClaudeAccount(id),
        isRetryAfterActive: (limits) => this.isRetryAfterActive(limits),
        getGeneration: () => this.inactiveClaudeAccountsGeneration,
        beginCycle: () => {
          const controller = this.beginFetchCycle()
          return { controller, signal: this.claudeUsageFetchSignal(controller.signal) }
        },
        finishCycle: (controller) => this.finishFetchCycle(controller),
        readsByHome: () => this.claudeReadsByHome(),
        allowUsagePanelSupplement: () => this.shouldAllowClaudeUsagePanelSupplement(),
        networkProxySettings: () => this.networkProxySettingsResolver?.(),
        rejectedTokens: this.inactiveClaudeRejectedTokens,
        cache: this.inactiveClaudeCache,
        fetching: this.inactiveClaudeFetching,
        mergeFetch: (fresh, before, current, startedAt) =>
          this.mergeInactiveClaudeFetch(fresh, before, current, startedAt),
        recordReading: (limits, accountId) => this.recordUsageReading(limits, accountId),
        pushToRenderer: () => this.pushToRenderer(),
        getActivePass: () => this.inactiveClaudeActivePass,
        setActivePass: (pass) => {
          this.inactiveClaudeActivePass = pass
        },
        takeQueuedForce: () => {
          const queued = this.inactiveClaudeQueuedForce
          this.inactiveClaudeQueuedForce = null
          return queued
        },
        setQueuedForce: (queued) => {
          this.inactiveClaudeQueuedForce = queued
        }
      },
      nativeChatPreview,
      force
    )
  }

  /** A request made while a saved-account fetch runs joins it instead of returning early. */
  fetchInactiveCodexAccountsOnOpen(force = false): Promise<void> {
    this.inactiveCodexFetchInFlight ??= this.readInactiveCodexAccounts(force).finally(() => {
      this.inactiveCodexFetchInFlight = null
    })
    return this.inactiveCodexFetchInFlight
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

  private inactiveAntigravityHost() {
    return this.buildInactiveAntigravityHost(
      () => this.isProviderUsageEnabled('antigravity'),
      (s) => this.providerUsageFetchSignal('antigravity', s),
      (a, k) => this.publishReconciledAccounts(a, k)
    )
  }

  fetchInactiveAntigravityAccountsOnOpen(force = false): Promise<void> {
    return startInactiveAntigravityFetch(this.inactiveAntigravityHost(), force)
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
      this.recordUsageReading(applied, account.id)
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

  private readonly isSwitchCheckEnabled = (p: SwitchAccountCheckProvider): boolean =>
    p === 'claude'
      ? this.isClaudeOAuthUsageEnabled() && this.isProviderUsageEnabled('claude')
      : this.isProviderUsageEnabled(p)

  /** The check `verifyAccountForSwitch` already settled; never reads usage or a login. */
  peekAccountSwitchCheck(provider: SwitchAccountCheckProvider, accountId: string, at = 0) {
    const host = { checks: this.switchAccountChecks, isEnabled: this.isSwitchCheckEnabled }
    return peekSwitchAccountCheck(host, provider, accountId, at)
  }

  /** Lazy per-candidate login check before an automatic switch, deduped and capped per 30 min. */
  verifyAccountForSwitch(
    provider: SwitchAccountCheckProvider,
    accountId: string,
    lastAuthenticatedAt = 0
  ): Promise<SwitchAccountCheckResult> {
    const cache = (p: 'claude' | 'codex') =>
      p === 'claude' ? this.inactiveClaudeCache : this.inactiveCodexCache
    return runSwitchAccountCheck(
      {
        checks: this.switchAccountChecks,
        isEnabled: this.isSwitchCheckEnabled,
        isRetryAfterActive: (p, id) =>
          p !== 'antigravity' && this.isRetryAfterActive(cache(p).get(id) ?? null),
        findClaudeAccount: (id) => this.inactiveClaudeAccountsResolver?.().find((a) => a.id === id),
        findCodexAccount: (id) => this.inactiveCodexAccountsResolver?.().find((a) => a.id === id),
        verifyAntigravityAccount: (id, signal) =>
          verifySingleInactiveAntigravityAccount(this.inactiveAntigravityHost(), id, signal),
        beginCycle: (p) => {
          const controller = this.beginFetchCycle()
          const s = controller.signal
          const signal =
            p === 'claude'
              ? this.claudeUsageFetchSignal(s)
              : p === 'antigravity'
                ? AbortSignal.any([
                    this.providerUsageFetchSignal('antigravity', s),
                    this.antigravityUsageAbortController.signal
                  ])
                : this.providerUsageFetchSignal('codex', s)
          return { controller, signal }
        },
        finishCycle: (c) => this.finishFetchCycle(c),
        setFetching: (p, id, active) => {
          if (p === 'antigravity') {
            return
          }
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
            const applied = this.mergeInactiveClaudeFetch(fresh, before, cur, startedAt)
            this.inactiveClaudeCache.set(id, applied)
            this.recordUsageReading(applied, id)
          }
        },
        applyCodexReading: (id, fresh) => {
          if (this.isCurrentInactiveCodexAccount(id)) {
            const applied = this.applyStalePolicy(fresh, this.inactiveCodexCache.get(id) ?? null)
            this.inactiveCodexCache.set(id, applied)
            this.recordUsageReading(applied, id)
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
