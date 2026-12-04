import { pickSwitchBackups } from './switch-backup-order'
import { RateLimitServicePolling } from './service-polling'
import {
  INACTIVE_CODEX_PROBE_STAGGER_MS,
  INACTIVE_FETCH_DEBOUNCE_MS,
  type InactiveCodexAccountInfo,
  type InactiveCodexHome
} from './service-types'
import { delayUnlessAborted } from '../../../shared/concurrency/abort-aware-delay'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'

type SwitchBackupRead = { ids: readonly string[]; isCurrent: () => boolean; signal?: AbortSignal }

function pruneStaleIds(
  store: { keys: () => Iterable<string>; delete: (id: string) => unknown },
  currentIds: Set<string>,
  keep?: Set<string>
): void {
  Array.from(store.keys())
    .filter((id) => !currentIds.has(id) && !keep?.has(id))
    .forEach((id) => store.delete(id))
}

export abstract class RateLimitServiceInactiveAccounts extends RateLimitServicePolling {
  protected abstract claudeReadsByHome(): Map<string, Promise<ProviderRateLimits>>

  private readonly switchBackupAttempts = {
    claude: new Map<string, number>(),
    codex: new Map<string, number>()
  }
  private readonly evictedCodexAccountGenerations = new Map<string, number>()

  async fetchInactiveClaudeAccountsOnOpen(
    nativeChatPreview = false,
    request?: SwitchBackupRead
  ): Promise<void> {
    const isEnabled = (): boolean =>
      this.isClaudeOAuthUsageEnabled() &&
      (request !== undefined ||
        (nativeChatPreview
          ? this.providerUsageGate.getPolicy('claude', false, true) !== 'disabled'
          : this.isProviderUsageEnabled('claude')))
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
      ? pickSwitchBackups(
          roster.filter((a) => a.managedAuthRuntime !== 'wsl'),
          request.ids,
          this.inactiveClaudeCache,
          this.switchBackupAttempts.claude
        )
      : roster
    if (accounts.length === 0) {
      return
    }
    const fetchGeneration = this.inactiveClaudeAccountsGeneration
    const controller = this.beginFetchCycle()
    const serviceSignal = this.claudeUsageFetchSignal(controller.signal, request !== undefined)
    const signal = request?.signal
      ? AbortSignal.any([serviceSignal, request.signal])
      : serviceSignal
    const readsByHome = this.claudeReadsByHome()
    const isCancelled = (): boolean =>
      signal.aborted ||
      fetchGeneration !== this.inactiveClaudeAccountsGeneration ||
      !isEnabled() ||
      request?.isCurrent() === false

    this.inactiveClaudeFetchInFlight = true
    if (!request) {
      accounts.forEach(({ id }) => this.inactiveClaudeFetching.add(id))
      this.pushToRenderer()
    }

    try {
      for (const account of accounts) {
        if (isCancelled()) {
          break
        }
        if (!this.isCurrentInactiveClaudeAccount(account.id)) {
          this.inactiveClaudeFetching.delete(account.id)
          this.inactiveClaudeCache.delete(account.id)
          if (!request) {
            this.pushToRenderer()
          }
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
            if (applied !== current) {
              this.inactiveReadingApplied('claude', account.id, applied, request !== undefined)
            }
          } else {
            this.inactiveClaudeCache.delete(account.id)
          }
        } catch {
          // Isolate each account's Keychain/network failure so siblings continue.
        }
        this.inactiveClaudeFetching.delete(account.id)
        if (!request) {
          this.pushToRenderer()
        }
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

  async fetchInactiveCodexAccountsOnOpen(request?: SwitchBackupRead): Promise<void> {
    if (!request && !this.isProviderUsageEnabled('codex')) {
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
      ? pickSwitchBackups(
          roster.filter((a) => a.readingAccount?.runtime === 'host'),
          request.ids,
          this.inactiveCodexCache,
          this.switchBackupAttempts.codex
        )
      : roster
    if (accounts.length === 0) {
      return
    }
    // Switching can activate a previewed account mid-fetch; ignore its stale preview result.
    const fetchGeneration = this.inactiveCodexAccountsGeneration
    const controller = this.beginFetchCycle()
    const serviceSignal = request
      ? controller.signal
      : this.providerUsageFetchSignal('codex', controller.signal)
    const signal = request?.signal
      ? AbortSignal.any([serviceSignal, request.signal])
      : serviceSignal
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
          if (!request) {
            this.pushToRenderer()
          }
          continue
        }
        const home = await account.resolveHome()
        if (isCancelled()) {
          break
        }
        if (home.kind === 'skip' || !this.isCurrentInactiveCodexAccount(account.id)) {
          continue
        }
        const read = this.readInactiveCodexAccount(
          account,
          home,
          isCancelled,
          signal,
          request !== undefined
        )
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
    signal: AbortSignal,
    forSwitch: boolean
  ): Promise<void> {
    if (!forSwitch) {
      this.inactiveCodexFetching.add(account.id)
      this.pushToRenderer()
    }
    try {
      const { fetchCodexRateLimits } = await import('../providers/codex/codex-fetcher')
      if (isCancelled()) {
        return
      }
      const before = this.inactiveCodexCache.get(account.id) ?? null
      const startedAt = Date.now()
      const evictedGen = this.evictedCodexAccountGenerations.get(account.id) ?? 0
      // Read the managed home directly; do not materialize credentials in the shared runtime.
      const fresh = await fetchCodexRateLimits({
        codexHomePath: home.managedHomePath,
        readingAccount: account.readingAccount,
        backendUsageOnly: home.backendUsageOnly,
        networkProxySettings: this.networkProxySettingsResolver?.(),
        signal
      })
      if (
        isCancelled() ||
        (this.evictedCodexAccountGenerations.get(account.id) ?? 0) !== evictedGen
      ) {
        return
      }
      if (!this.isCurrentInactiveCodexAccount(account.id)) {
        this.inactiveCodexCache.delete(account.id)
        return
      }
      const current = this.inactiveCodexCache.get(account.id) ?? null
      const applied = this.resolveCodexFetchApply(fresh, before, current, startedAt)
      this.inactiveCodexCache.set(account.id, applied)
      if (applied !== current) {
        this.inactiveReadingApplied('codex', account.id, applied, forSwitch)
      }
    } catch {
      // Isolate per-account failures so sibling previews continue.
    } finally {
      this.inactiveCodexFetching.delete(account.id)
      if (!forSwitch) {
        this.pushToRenderer()
      }
    }
  }

  evictInactiveClaudeCache(accountId: string): void {
    this.inactiveClaudeAccountsGeneration += 1
    this.inactiveClaudeCache.delete(accountId)
    this.inactiveClaudeFetching.delete(accountId)
    this.pushToRenderer()
  }

  protected pruneInactiveClaudeState(): void {
    const ids = new Set((this.inactiveClaudeAccountsResolver?.() ?? []).map((a) => a.id))
    pruneStaleIds(this.inactiveClaudeCache, ids)
    pruneStaleIds(this.inactiveClaudeFetching, ids)
  }

  protected pruneInactiveCodexState(): void {
    const ids = new Set((this.inactiveCodexAccountsResolver?.() ?? []).map((a) => a.id))
    pruneStaleIds(this.inactiveCodexCache, ids)
    pruneStaleIds(this.inactiveCodexFetching, ids)
    pruneStaleIds(this.evictedCodexAccountGenerations, ids, this.inactiveCodexFetching)
  }

  evictInactiveCodexCache(accountId: string): void {
    // Fence in-flight previews for this account without invalidating sibling fetches/results.
    const next = (this.evictedCodexAccountGenerations.get(accountId) ?? 0) + 1
    this.evictedCodexAccountGenerations.set(accountId, next)
    this.inactiveCodexCache.delete(accountId)
    this.inactiveCodexFetching.delete(accountId)
    this.pushToRenderer()
  }
}
