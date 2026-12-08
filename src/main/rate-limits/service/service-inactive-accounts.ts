import { RateLimitServicePolling } from './service-polling'
import {
  INACTIVE_FETCH_DEBOUNCE_MS,
  type InactiveCodexAccountInfo,
  type InactiveCodexHome
} from './service-types'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { fetchCodexRateLimits as FetchCodexRateLimitsFn } from '../providers/codex/codex-fetcher'

/** Max concurrent inactive Codex/Claude account reads so cold opens finish in ~2 waves instead of 1-by-1. */
export const INACTIVE_ACCOUNT_FETCH_CONCURRENCY = 3

async function runBoundedConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  isCancelled: () => boolean,
  worker: (item: T) => Promise<void>
): Promise<void> {
  let nextIndex = 0
  const runWorker = async (): Promise<void> => {
    while (!isCancelled()) {
      const index = nextIndex
      if (index >= items.length) {
        return
      }
      nextIndex += 1
      await worker(items[index])
    }
  }
  const workerCount = Math.min(Math.max(1, concurrency), items.length)
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()))
}

export abstract class RateLimitServiceInactiveAccounts extends RateLimitServicePolling {
  protected abstract claudeReadsByHome(): Map<string, Promise<ProviderRateLimits>>

  async fetchInactiveClaudeAccountsOnOpen(nativeChatPreview = false, force = false): Promise<void> {
    const isEnabled = (): boolean =>
      this.isClaudeOAuthUsageEnabled() &&
      (nativeChatPreview
        ? this.providerUsageGate.getPolicy('claude', false, true) !== 'disabled'
        : this.isProviderUsageEnabled('claude'))
    if (!isEnabled() || this.inactiveClaudeFetchInFlight) {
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

    this.inactiveClaudeFetchInFlight = true
    accounts.forEach(({ id }) => this.inactiveClaudeFetching.add(id))
    this.pushToRenderer()

    const batchResults = new Map<
      string,
      { fresh: ProviderRateLimits; before: ProviderRateLimits | null; startedAt: number }
    >()
    const batchEvictions = new Set<string>()

    try {
      const { fetchInactiveClaudeAccountUsage } =
        await import('../providers/claude/claude-managed-account-usage')
      await runBoundedConcurrency(
        accounts,
        INACTIVE_ACCOUNT_FETCH_CONCURRENCY,
        isCancelled,
        async (account) => {
          if (!this.isCurrentInactiveClaudeAccount(account.id)) {
            batchEvictions.add(account.id)
            return
          }
          try {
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
              return
            }
            if (this.isCurrentInactiveClaudeAccount(account.id)) {
              batchResults.set(account.id, { fresh, before, startedAt })
            } else {
              batchEvictions.add(account.id)
            }
          } catch {
            // Isolate each account's Keychain/network failure so siblings continue.
          }
        }
      )

      if (!isCancelled()) {
        for (const id of batchEvictions) {
          this.inactiveClaudeCache.delete(id)
        }
        for (const [id, { fresh, before, startedAt }] of batchResults) {
          if (this.isCurrentInactiveClaudeAccount(id)) {
            const current = this.inactiveClaudeCache.get(id) ?? null
            const applied = this.mergeInactiveClaudeFetch(fresh, before, current, startedAt)
            this.inactiveClaudeCache.set(id, applied)
            this.recordUsageReading(applied, id)
          } else {
            this.inactiveClaudeCache.delete(id)
          }
        }
        this.lastInactiveClaudeFetchAt = Date.now()
      }
    } finally {
      this.inactiveClaudeFetching.clear()
      this.inactiveClaudeFetchInFlight = false
      this.pushToRenderer()
      this.finishFetchCycle(controller)
    }
  }

  async fetchInactiveCodexAccountsOnOpen(force = false): Promise<void> {
    if (!this.isProviderUsageEnabled('codex')) {
      return
    }
    if (!force && Date.now() - this.lastInactiveCodexFetchAt < INACTIVE_FETCH_DEBOUNCE_MS) {
      return
    }
    this.pruneInactiveCodexState()
    if (this.inactiveCodexFetchInFlight) {
      return
    }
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
    this.inactiveCodexFetchInFlight = true
    accounts.forEach(({ id }) => this.inactiveCodexFetching.add(id))
    this.pushToRenderer()

    const batchResults = new Map<string, ProviderRateLimits>()
    const batchEvictions = new Set<string>()

    try {
      const { fetchCodexRateLimits } = await import('../providers/codex/codex-fetcher')
      await runBoundedConcurrency(
        accounts,
        INACTIVE_ACCOUNT_FETCH_CONCURRENCY,
        isCancelled,
        async (account) => {
          if (!this.isCurrentInactiveCodexAccount(account.id)) {
            batchEvictions.add(account.id)
            return
          }
          try {
            const home = await account.resolveHome()
            if (isCancelled()) {
              return
            }
            if (home.kind === 'skip' || !this.isCurrentInactiveCodexAccount(account.id)) {
              return
            }
            const fresh = await this.readInactiveCodexAccount(
              account,
              home,
              fetchCodexRateLimits,
              isCancelled,
              signal
            )
            if (fresh) {
              batchResults.set(account.id, fresh)
            }
          } catch {
            // Isolate per-account resolveHome/fetch failures so siblings continue.
          }
        }
      )
      if (!isCancelled()) {
        for (const id of batchEvictions) {
          this.inactiveCodexCache.delete(id)
        }
        for (const [id, fresh] of batchResults) {
          if (this.isCurrentInactiveCodexAccount(id)) {
            const cached = this.inactiveCodexCache.get(id) ?? null
            const applied = this.applyStalePolicy(fresh, cached)
            this.inactiveCodexCache.set(id, applied)
            this.recordUsageReading(applied, id)
          } else {
            this.inactiveCodexCache.delete(id)
          }
        }
        this.lastInactiveCodexFetchAt = Date.now()
      }
    } finally {
      this.inactiveCodexFetching.clear()
      this.inactiveCodexFetchInFlight = false
      this.pushToRenderer()
      this.finishFetchCycle(controller)
    }
  }

  private async readInactiveCodexAccount(
    account: InactiveCodexAccountInfo,
    home: Extract<InactiveCodexHome, { kind: 'ready' }>,
    fetchCodexRateLimits: typeof FetchCodexRateLimitsFn,
    isCancelled: () => boolean,
    signal: AbortSignal
  ): Promise<ProviderRateLimits | null> {
    // Read the managed home directly; do not materialize credentials in the shared runtime.
    const fresh = await fetchCodexRateLimits({
      codexHomePath: home.managedHomePath,
      readingAccount: account.readingAccount,
      backendUsageOnly: home.backendUsageOnly,
      networkProxySettings: this.networkProxySettingsResolver?.(),
      signal
    })
    if (isCancelled() || !this.isCurrentInactiveCodexAccount(account.id)) {
      return null
    }
    return fresh
  }

  evictInactiveClaudeCache(accountId: string): void {
    this.inactiveClaudeAccountsGeneration += 1
    this.inactiveClaudeCache.delete(accountId)
    this.inactiveClaudeFetching.delete(accountId)
    this.pushToRenderer()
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
