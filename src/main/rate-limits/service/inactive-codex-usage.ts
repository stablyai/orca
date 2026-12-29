import { delayUnlessAborted } from '../../../shared/concurrency/abort-aware-delay'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { ClaudeUsageProxySettings } from '../providers/claude/claude-settings-proxy'
import { isRetryAfterActive } from './failure-backoff'
import type { FetchCycles } from './fetch-cycles'
import {
  externalUsageProvenance,
  toExternalUsageAccountId,
  type ExternalUsageReadOutcome,
  type ExternalUsageService
} from './external-usage-service'
import { pruneInactiveUsage } from './inactive-account-readings'
import type { ProviderUsageGate } from './provider-usage-gate'
import { applyStalePolicy } from './service-result-policy'
import {
  INACTIVE_CODEX_PROBE_STAGGER_MS,
  INACTIVE_FETCH_DEBOUNCE_MS,
  STALE_THRESHOLD_MS,
  type InactiveCodexAccountInfo,
  type InactiveCodexHome
} from './service-types'
import type { UsageReadingHistory } from './usage-reading-history'

/** Usage of the saved Codex accounts other than the one the poll reads. */
export class InactiveCodexUsage {
  readonly cache = new Map<string, ProviderRateLimits>()
  readonly fetching = new Set<string>()
  private accountsResolver: (() => InactiveCodexAccountInfo[]) | null = null
  private generation = 0
  private lastFetchAt = 0
  /** When a switch's read last got a 429, per account: it often names no wait time. */
  private readonly refusedAt = new Map<string, number>()
  private inFlight: { generation: number; plain: boolean; done: Promise<void> } | null = null

  constructor(
    private readonly deps: {
      gate: ProviderUsageGate
      cycles: FetchCycles
      externalUsage?: ExternalUsageService
      history: UsageReadingHistory
      isStopped: () => boolean
      push: () => void
      networkProxySettings: () => ClaudeUsageProxySettings | undefined
    }
  ) {}

  setAccountsResolver(resolver: () => InactiveCodexAccountInfo[]): void {
    this.accountsResolver = resolver
    this.discardRunningReads()
  }

  discardRunningReads(): void {
    this.generation += 1
    this.prune()
  }

  /** `only` is a switch's plain read of those accounts; without it the menu reads them all. */
  async fetch(force = false, only?: ReadonlySet<string>): Promise<void> {
    const plain = only !== undefined
    const { gate, isStopped, cycles, push } = this.deps
    if (!gate.isEnabled('codex')) {
      return
    }
    if (!force && Date.now() - this.lastFetchAt < INACTIVE_FETCH_DEBOUNCE_MS) {
      return
    }
    this.prune()
    const active = this.inFlight
    if (active) {
      if (plain) {
        return active.done
      }
      if (active.plain) {
        // A switch's plain read has no credits or renewal, so it never stands in for the menu's own.
        await active.done
        return isStopped() ? undefined : this.fetch(force)
      }
      if (!force) {
        return
      }
      const requestedGeneration = this.generation
      if (active.generation === requestedGeneration) {
        return active.done
      }
      // An account switch discards the old pass, so it cannot satisfy a later manual refresh.
      await active.done
      if (!isStopped() && requestedGeneration === this.generation) {
        return this.fetch(true)
      }
      return
    }
    let accounts = (this.accountsResolver?.() ?? []).filter(
      (account) =>
        !isRetryAfterActive(this.cache.get(account.id) ?? null) &&
        (!only ||
          (only.has(account.id) &&
            Date.now() - (this.refusedAt.get(account.id) ?? 0) >= STALE_THRESHOLD_MS))
    )
    if (accounts.length === 0) {
      return
    }
    // Switching can activate a previewed account mid-fetch; ignore its stale preview result.
    const fetchGeneration = this.generation
    const controller = cycles.begin()
    const signal = gate.fetchSignal('codex', controller.signal)
    const isCancelled = (): boolean => signal.aborted || fetchGeneration !== this.generation
    const done = Promise.withResolvers<void>()
    this.inFlight = { generation: fetchGeneration, plain, done: done.promise }

    let staggerNextProbe = false
    const concurrentReads: Promise<unknown>[] = []
    try {
      accounts = await this.readExternalAccounts(accounts, signal, force, isCancelled)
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
        if (!this.isCurrent(account.id)) {
          this.cache.delete(account.id)
          push()
          continue
        }
        const home = await account.resolveHome()
        if (isCancelled()) {
          break
        }
        if (home.kind === 'skip' || !this.isCurrent(account.id)) {
          continue
        }
        const read = this.readAccount(account, home, isCancelled, signal, plain)
        // The menu can overlap probes. Switch reads wait for each response in case of a 429.
        if (home.backendUsageOnly && !plain) {
          concurrentReads.push(read)
          continue
        }
        staggerNextProbe = !home.backendUsageOnly
        if ((await read) === 'rate-limited' && plain) {
          this.refusedAt.set(account.id, Date.now())
          break
        }
      }
    } finally {
      await Promise.all(concurrentReads)
      this.inFlight = null
      done.resolve()
      cycles.finish(controller)
    }
    if (!isCancelled() && !plain) {
      this.lastFetchAt = Date.now()
    }
  }

  evict(accountId: string): void {
    // Clear one account without invalidating sibling fetches/results.
    this.cache.delete(accountId)
    this.fetching.delete(accountId)
    this.deps.push()
  }

  prune(): void {
    pruneInactiveUsage(this.accountsResolver?.(), this.cache, this.fetching)
  }

  private isCurrent(accountId: string): boolean {
    return (this.accountsResolver?.() ?? []).some((account) => account.id === accountId)
  }

  private async fetchForHome(
    account: InactiveCodexAccountInfo,
    home: Extract<InactiveCodexHome, { kind: 'ready' }>,
    signal: AbortSignal,
    plain: boolean
  ): Promise<ProviderRateLimits | null> {
    const { fetchCodexRateLimits } = await import('../providers/codex/codex-fetcher')
    if (signal.aborted) {
      return null
    }
    return fetchCodexRateLimits({
      codexHomePath: home.managedHomePath,
      readingAccount: account.readingAccount,
      backendUsageOnly: plain ? 'plain' : home.backendUsageOnly,
      networkProxySettings: this.deps.networkProxySettings(),
      signal
    })
  }

  private async readAccount(
    account: InactiveCodexAccountInfo,
    home: Extract<InactiveCodexHome, { kind: 'ready' }>,
    isCancelled: () => boolean,
    signal: AbortSignal,
    plain: boolean
  ): Promise<'rate-limited' | void> {
    const { push, history } = this.deps
    this.fetching.add(account.id)
    push()
    try {
      // Read the managed home directly; do not materialize credentials in the shared runtime.
      const fresh = await this.fetchForHome(account, home, signal, plain)
      if (!fresh || isCancelled()) {
        return
      }
      if (!this.isCurrent(account.id)) {
        this.cache.delete(account.id)
        return
      }
      const cached = this.cache.get(account.id) ?? null
      const applied = applyStalePolicy(fresh, cached)
      if (plain && fresh.status === 'ok' && fresh.rateLimitResetCredits === undefined) {
        applied.rateLimitResetCredits = cached?.rateLimitResetCredits
      }
      this.cache.set(account.id, applied)
      history.record(applied, account.id)
      if (fresh.usageMetadata?.failureKind === 'rate-limited') {
        return 'rate-limited'
      }
    } catch {
      // Isolate per-account failures so sibling previews continue.
    } finally {
      this.fetching.delete(account.id)
      push()
    }
  }

  /** Reads externally sourced accounts at once; returns the accounts native probes still need. */
  private async readExternalAccounts(
    accounts: InactiveCodexAccountInfo[],
    signal: AbortSignal,
    force: boolean,
    isCancelled: () => boolean
  ): Promise<InactiveCodexAccountInfo[]> {
    const externalUsage = this.deps.externalUsage
    if (!externalUsage?.hasAnyExternal('codex')) {
      return accounts
    }
    // Force reaches every read: accounts may use different commands, and the runner joins shared ones.
    const settled = await Promise.all(
      accounts.map(async (account) => ({
        account,
        outcome: await readInactiveCodexExternal(externalUsage, account, signal, force)
      }))
    )
    if (isCancelled()) {
      return []
    }
    const remaining: InactiveCodexAccountInfo[] = []
    for (const { account, outcome } of settled) {
      if (!this.isCurrent(account.id)) {
        continue
      }
      if (!outcome.handled) {
        remaining.push(account)
        continue
      }
      this.cache.set(account.id, outcome.reading)
      this.deps.history.record(outcome.reading, account.id)
    }
    if (remaining.length < settled.length) {
      this.deps.push()
    }
    return remaining
  }
}

function readInactiveCodexExternal(
  externalUsage: ExternalUsageService,
  account: InactiveCodexAccountInfo,
  signal: AbortSignal,
  force: boolean
): Promise<ExternalUsageReadOutcome> {
  const source = externalUsage.resolveFor('codex', account.id)
  if (source.mode === 'native') {
    return Promise.resolve({ handled: false })
  }
  const runtime = account.readingAccount?.runtime ?? 'host'
  const target = {
    runtime,
    wslDistro: runtime === 'wsl' ? (account.readingAccount?.wslDistro ?? null) : null
  }
  const accountId = toExternalUsageAccountId(
    'codex',
    account.readingAccount?.accountId ?? account.id
  )
  return externalUsage.readCodex(source.external, {
    target,
    readingAccount: { accountId, ...target },
    provenance: externalUsageProvenance(accountId, target),
    signal,
    force
  })
}
