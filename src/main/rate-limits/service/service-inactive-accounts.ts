import { isSameUsageSlot } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import { RateLimitServicePolling } from './service-polling'
import {
  INACTIVE_CODEX_PROBE_STAGGER_MS,
  INACTIVE_FETCH_DEBOUNCE_MS,
  type PreviewResolver,
  type SelectedUsageSlots,
  type InactiveCodexAccountInfo,
  type InactiveCodexHome
} from './service-types'
import { startInactiveAntigravityFetch } from './service-inactive-antigravity'
import { runInactiveClaudeAccountsCoordinator } from './service-inactive-claude-fetch'
import { delayUnlessAborted } from '../../../shared/concurrency/abort-aware-delay'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'

export abstract class RateLimitServiceInactiveAccounts extends RateLimitServicePolling {
  protected abstract claudeReadsByHome(): Map<string, Promise<ProviderRateLimits>>

  async fetchInactiveClaudeAccountsOnOpen(nativeChatPreview = false, force = false): Promise<void> {
    await runInactiveClaudeAccountsCoordinator(
      {
        coord: this.inactiveClaudeCoord,
        isEnabled: (preview) =>
          this.isClaudeOAuthUsageEnabled() &&
          (preview
            ? this.providerUsageGate.getPolicy('claude', false, true) !== 'disabled'
            : this.isProviderUsageEnabled('claude')),
        isStopped: () => this.publicationStopped,
        getLastFetchAt: () =>
          this.inactiveClaudeCoord.lastFetchGen === this.inactiveClaudeAccountsGeneration
            ? this.lastInactiveClaudeFetchAt
            : 0,
        setLastFetchAt: (at) => {
          this.lastInactiveClaudeFetchAt = at
          this.inactiveClaudeCoord.lastFetchGen = this.inactiveClaudeAccountsGeneration
        },
        resolveAccounts: () => this.pruneInactiveClaudeState(),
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
        cache: this.inactiveClaudeCache,
        fetching: this.inactiveClaudeFetching,
        mergeFetch: (fresh, before, current, startedAt) =>
          this.mergeInactiveClaudeFetch(fresh, before, current, startedAt),
        recordReading: (limits, accountId) => this.recordUsageReading(limits, accountId),
        pushToRenderer: () => this.pushToRenderer()
      },
      nativeChatPreview,
      force
    )
  }

  async fetchInactiveCodexAccountsOnOpen(force = false): Promise<void> {
    if (!this.isProviderUsageEnabled('codex')) {
      return
    }
    if (!force && Date.now() - this.lastInactiveCodexFetchAt < INACTIVE_FETCH_DEBOUNCE_MS) {
      return
    }
    const { accounts: previews } = this.pruneInactiveCodexState()
    if (this.evictedDuringCodexPass) {
      return
    }
    const accounts = previews.filter(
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
    this.evictedDuringCodexPass = new Set()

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
        if (!this.canApplyCodexPreview(account.id)) {
          this.pushToRenderer()
          continue
        }
        const home = await account.resolveHome()
        if (isCancelled()) {
          break
        }
        if (home.kind === 'skip' || !this.canApplyCodexPreview(account.id)) {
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
      this.evictedDuringCodexPass = null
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

  private canApplyCodexPreview(id: string) {
    return !this.evictedDuringCodexPass?.has(id) && this.isCurrentInactiveCodexAccount(id)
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
      if (!this.canApplyCodexPreview(account.id)) {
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
    this.lastInactiveClaudeFetchAt = 0
    this.inactiveClaudeCoord.activePass?.abort()
    this.inactiveClaudeCache.delete(accountId)
    this.inactiveClaudeFetching.delete(accountId)
    this.pushToRenderer()
  }

  private pruneInactiveMap<T extends { id: string }>(
    resolve: PreviewResolver<T> | null,
    cache: Map<string, ProviderRateLimits>,
    fetching: Set<string>
  ) {
    const selected: SelectedUsageSlots = new Map()
    const accounts = resolve?.(selected) ?? []
    const size = cache.size + fetching.size
    const currentIds = new Set(accounts.map((account) => account.id))
    for (const [accountId, reading] of cache) {
      const meta = reading.usageMetadata
      if (
        !currentIds.has(accountId) &&
        !selected
          .get(accountId)
          ?.some((slot) =>
            isSameUsageSlot(
              slot,
              meta?.readingAccount ?? meta?.attemptedAccount ?? meta?.authFailureAccount
            )
          )
      ) {
        cache.delete(accountId)
      }
    }
    for (const accountId of fetching) {
      if (!currentIds.has(accountId)) {
        fetching.delete(accountId)
      }
    }
    return { accounts, currentIds, pruned: cache.size + fetching.size !== size }
  }

  protected retainOutgoingUsage(p: 'claude' | 'codex', outId: string) {
    const prev = this.state[p]
    if (!prev || !this.hasOutgoingAccountUsage(p, outId)) {
      return
    }
    const cache = p === 'claude' ? this.inactiveClaudeCache : this.inactiveCodexCache
    const retained = cache.get(outId)
    if (retained) {
      const stamp = prev.usageMetadata
      const prior = retained.usageMetadata
      if (
        prev.updatedAt < retained.updatedAt ||
        !isSameUsageSlot(
          stamp?.readingAccount ?? stamp?.attemptedAccount,
          prior?.readingAccount ?? prior?.attemptedAccount
        )
      ) {
        return
      }
    }
    cache.set(outId, prev)
  }

  protected pruneInactiveClaudeState() {
    return this.pruneInactiveMap(
      this.inactiveClaudeAccountsResolver,
      this.inactiveClaudeCache,
      this.inactiveClaudeFetching
    )
  }

  protected pruneInactiveCodexState() {
    return this.pruneInactiveMap(
      this.inactiveCodexAccountsResolver,
      this.inactiveCodexCache,
      this.inactiveCodexFetching
    )
  }

  evictInactiveCodexCache(accountId: string): void {
    // Clear one account without invalidating sibling fetches/results.
    this.evictedDuringCodexPass?.add(accountId)
    this.inactiveCodexCache.delete(accountId)
    this.inactiveCodexFetching.delete(accountId)
    this.pushToRenderer()
  }
}
