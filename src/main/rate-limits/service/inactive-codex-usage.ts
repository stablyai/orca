import { delayUnlessAborted } from '#shared/concurrency/abort-aware-delay'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { ClaudeUsageProxySettings } from '../providers/claude/claude-settings-proxy'
import { isRetryAfterActive } from './failure-backoff'
import type { FetchCycles } from './fetch-cycles'
import { pruneInactiveUsage } from './inactive-account-readings'
import type { ProviderUsageGate } from './provider-usage-gate'
import { applyStalePolicy, keepKnownFullReading } from './service-result-policy'
import {
  INACTIVE_CODEX_PROBE_STAGGER_MS,
  INACTIVE_FETCH_DEBOUNCE_MS,
  STALE_THRESHOLD_MS,
  type InactiveCodexAccountInfo,
  type InactiveCodexHome
} from './service-types'
import type { UsageReadingHistory } from './usage-reading-history'

type ActiveResetProbeResult = {
  probed: boolean
  backendUsageOnly: boolean
  rateLimited: boolean
}

type ActiveResetProbe = {
  accountId: string
  generation: number
  controller: AbortController
  done: Promise<ActiveResetProbeResult>
}

type InactiveCodexResetProbeResult =
  | { status: 'completed'; reading: ProviderRateLimits }
  | { status: 'failed' }
  | { status: 'cancelled' }
  | { status: 'skipped' }

type InactiveCodexUsageHooks = {
  onChanged?: () => void
  onEvicted?: (accountId: string) => void
  onPruned?: (currentIds: ReadonlySet<string>) => void
  onAccountProbed?: (accountId: string, at: number) => void
  onReadingApplied?: (accountId: string, reading: ProviderRateLimits) => void
}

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
  private activeResetProbe: ActiveResetProbe | null = null
  private hooks: InactiveCodexUsageHooks = {}

  constructor(
    private readonly deps: {
      gate: ProviderUsageGate
      cycles: FetchCycles
      history: UsageReadingHistory
      isStopped: () => boolean
      push: () => void
      networkProxySettings: () => ClaudeUsageProxySettings | undefined
    }
  ) {}

  setHooks(hooks: InactiveCodexUsageHooks): void {
    this.hooks = hooks
  }

  isBusy(): boolean {
    return this.inFlight !== null || this.activeResetProbe !== null
  }

  hasAccountsResolver(): boolean {
    return this.accountsResolver !== null
  }

  getAccounts(): InactiveCodexAccountInfo[] {
    return this.accountsResolver?.() ?? []
  }

  getRefusedAt(): ReadonlyMap<string, number> {
    return this.refusedAt
  }

  setAccountsResolver(resolver: () => InactiveCodexAccountInfo[]): void {
    this.accountsResolver = resolver
    this.discardRunningReads()
  }

  discardRunningReads(): void {
    this.generation += 1
    this.activeResetProbe?.controller.abort()
    this.prune()
    this.hooks.onChanged?.()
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
    const accounts = (this.accountsResolver?.() ?? []).filter(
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
      // Join an in-flight targeted reset probe so we never spawn two app-servers or double-probe that account.
      const coalescedIds = new Set<string>()
      const joinedReset = this.activeResetProbe
      if (joinedReset) {
        const joined = await joinedReset.done
        if (isCancelled()) {
          return
        }
        if (joined.probed && joinedReset.generation === fetchGeneration) {
          coalescedIds.add(joinedReset.accountId)
          staggerNextProbe = !joined.backendUsageOnly
          if (
            plain &&
            joined.rateLimited &&
            accounts.some((account) => account.id === joinedReset.accountId)
          ) {
            return
          }
        }
      }
      for (const account of accounts) {
        if (isCancelled()) {
          break
        }
        if (coalescedIds.has(account.id)) {
          continue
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
        if ((await read).rateLimited && plain) {
          this.refusedAt.set(account.id, Date.now())
          break
        }
      }
    } finally {
      await Promise.all(concurrentReads)
      this.inFlight = null
      done.resolve()
      cycles.finish(controller)
      this.hooks.onChanged?.()
    }
    if (!isCancelled() && !plain) {
      this.lastFetchAt = Date.now()
    }
  }

  /** Targeted single-account refresh triggered after an inactive Codex usage window resets. */
  async refreshAccountForReset(
    account: InactiveCodexAccountInfo,
    onProbeStarted: () => void
  ): Promise<InactiveCodexResetProbeResult> {
    const { gate, isStopped, cycles } = this.deps
    if (!gate.isEnabled('codex') || isStopped() || this.isBusy() || !this.isCurrent(account.id)) {
      return { status: 'cancelled' }
    }
    const fetchGeneration = this.generation
    const controller = cycles.begin()
    const signal = gate.fetchSignal('codex', controller.signal)
    const isCancelled = (): boolean =>
      signal.aborted ||
      isStopped() ||
      !gate.isEnabled('codex') ||
      fetchGeneration !== this.generation
    const done = Promise.withResolvers<ActiveResetProbeResult>()
    const probe: ActiveResetProbe = {
      accountId: account.id,
      generation: fetchGeneration,
      controller,
      done: done.promise
    }
    this.activeResetProbe = probe
    let probed = false
    let backendUsageOnly = false
    let rateLimited = false
    try {
      const home = await account.resolveHome()
      if (isCancelled() || !this.isCurrent(account.id)) {
        return { status: 'cancelled' }
      }
      if (home.kind === 'skip') {
        return { status: 'skipped' }
      }
      probed = true
      backendUsageOnly = home.backendUsageOnly === true
      onProbeStarted()
      const outcome = await this.readAccount(account, home, isCancelled, signal, false)
      if (outcome.rateLimited) {
        rateLimited = true
        this.refusedAt.set(account.id, Date.now())
      }
      if (outcome.status === 'cancelled') {
        return { status: 'cancelled' }
      }
      if (outcome.status === 'applied' && outcome.applied?.status === 'ok') {
        return { status: 'completed', reading: outcome.applied }
      }
      return { status: 'failed' }
    } finally {
      if (this.activeResetProbe === probe) {
        this.activeResetProbe = null
      }
      done.resolve({
        probed: probed && !controller.signal.aborted,
        backendUsageOnly,
        rateLimited
      })
      cycles.finish(controller)
    }
  }

  evict(accountId: string): void {
    // Clear one account without invalidating sibling fetches/results.
    if (this.activeResetProbe?.accountId === accountId) {
      this.activeResetProbe.controller.abort()
    }
    this.cache.delete(accountId)
    this.fetching.delete(accountId)
    this.refusedAt.delete(accountId)
    this.hooks.onEvicted?.(accountId)
    this.deps.push()
  }

  prune(): void {
    const accounts = this.accountsResolver?.()
    pruneInactiveUsage(accounts, this.cache, this.fetching)
    if (accounts !== undefined) {
      const currentIds = new Set(accounts.map((account) => account.id))
      for (const accountId of this.refusedAt.keys()) {
        if (!currentIds.has(accountId)) {
          this.refusedAt.delete(accountId)
        }
      }
      this.hooks.onPruned?.(currentIds)
    }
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
  ): Promise<{
    status: 'applied' | 'failed' | 'cancelled'
    rateLimited: boolean
    applied: ProviderRateLimits | null
  }> {
    const { push, history } = this.deps
    this.fetching.add(account.id)
    push()
    try {
      // Read the managed home directly; do not materialize credentials in the shared runtime.
      const fresh = await this.fetchForHome(account, home, signal, plain)
      if (!fresh || isCancelled()) {
        return { status: 'cancelled', rateLimited: false, applied: null }
      }
      if (!this.isCurrent(account.id)) {
        this.cache.delete(account.id)
        return { status: 'cancelled', rateLimited: false, applied: null }
      }
      this.hooks.onAccountProbed?.(account.id, Date.now())
      const cached = this.cache.get(account.id) ?? null
      const merged = applyStalePolicy(fresh, cached)
      const applied = plain ? keepKnownFullReading(merged, cached) : merged
      if (plain && fresh.status === 'ok' && fresh.rateLimitResetCredits === undefined) {
        applied.rateLimitResetCredits = cached?.rateLimitResetCredits
      }
      this.cache.set(account.id, applied)
      this.hooks.onReadingApplied?.(account.id, applied)
      history.record(applied, account.id)
      return {
        status: 'applied',
        rateLimited: fresh.usageMetadata?.failureKind === 'rate-limited',
        applied
      }
    } catch {
      if (isCancelled()) {
        return { status: 'cancelled', rateLimited: false, applied: null }
      }
      this.hooks.onAccountProbed?.(account.id, Date.now())
      // Isolate per-account failures so sibling previews continue.
      return { status: 'failed', rateLimited: false, applied: null }
    } finally {
      this.fetching.delete(account.id)
      push()
    }
  }
}
