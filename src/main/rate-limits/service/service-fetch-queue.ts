import { RateLimitServiceExplicitProviderCycles } from './service-explicit-provider-cycles'
import * as readingFetch from './antigravity-reading-fetch'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
// prettier-ignore
import type { RateLimitState } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
// prettier-ignore
import { MIN_REFETCH_MS, type DeepSeekRateLimitConfig, type MiniMaxRateLimitConfig, type ZcodePlanRateLimitConfig } from './service-types'
import * as cf from './service-claude-freshness'

type FetchCycle = (signal: AbortSignal) => Promise<void>
type GatedFetchOptions = cf.FullFetchOptions & { allowDisabled?: boolean }
// prettier-ignore
type BooleanQueuedFlag = 'grokOnlyFetchQueued' | 'cursorOnlyFetchQueued' | 'copilotOnlyFetchQueued' | 'openCodeGoOnlyFetchQueued' | 'zcodeOnlyFetchQueued' | 'deepseekOnlyFetchQueued'

export abstract class RateLimitServiceFetchQueue extends RateLimitServiceExplicitProviderCycles {
  private missingKimiFetchQueued = false

  protected clearQueuedKimiFetch(): void {
    this.missingKimiFetchQueued = false
  }

  protected override clearSharedQueuedFetches(): void {
    super.clearSharedQueuedFetches()
    this.missingKimiFetchQueued = false
  }

  protected canRunQueuedKimiFetch(): boolean {
    return this.isProviderUsageEnabled('kimi')
  }

  protected abstract shouldBackgroundPoll(): boolean

  protected async fetchMissingKimiUsage(): Promise<void> {
    if (!this.isProviderUsageEnabled('kimi')) {
      return
    }
    if (this.isFetching) {
      this.missingKimiFetchQueued = true
      return
    }
    return this.runFetchQueue((signal) => this.runFetchKimiOnlyCycle(signal))
  }

  protected onFetchQueueSettled(): void {}

  protected async fetchAll(options?: cf.FullFetchOptions & { startedAt?: number }): Promise<void> {
    // Antigravity runs on its own lane so slow `agy` CLI probes never serialize other providers.
    // A busy shared lane makes every focus event plan a full fetch; don't spawn agy for each one.
    if (
      options?.force ||
      !this.isFetching ||
      !this.isWithinRefetchLimit(this.antigravityFetchStartedAt)
    ) {
      void this.fetchAntigravityOnly({ force: options?.force ?? false }).catch(() => {})
    }
    if (this.isFetching) {
      if (options?.force || options?.scheduled) {
        const q = this.fullFetchQueued
        this.fullFetchQueued = cf.mergeQueuedFullFetch(q, options, this.claudeScope(), Date.now())
        return this.waitForFetchIdle()
      }
      return
    }
    const startedAt = options?.startedAt ?? Date.now()
    this.pollScheduler.markRegularPoll(startedAt)
    for (const provider of ['claude', 'codex', 'kimi', 'grok', 'antigravity'] as const) {
      if (
        this.state[provider]?.status === 'error' &&
        (options?.force || !this.shouldSkipAutomatedFetch(provider, this.state[provider])) &&
        this.lastActiveFailureRetryAtByProvider[provider] > 0
      ) {
        this.lastActiveFailureRetryAtByProvider[provider] = startedAt
      }
    }
    // Only user-forced refreshes bypass Retry-After.
    const opts = cf.buildImmediateFullFetchOptions(options, this.claudeScope(), startedAt)
    return this.runFetchQueue((signal) => this.runFetchAllCycle(signal, opts))
  }

  private fetchGatedProvider(
    flag: 'codexOnlyFetchQueued' | 'claudeOnlyFetchQueued' | 'kimiOnlyFetchQueued',
    run: FetchCycle,
    o?: GatedFetchOptions
  ): Promise<void> {
    if (this.isFetching) {
      if (o?.force) {
        const scope = flag === 'claudeOnlyFetchQueued' ? this.claudeScope() : null
        this[flag] = cf.mergeQueuedGatedFetch(this[flag], o, scope, Date.now())
        return this.waitForFetchIdle()
      }
      return Promise.resolve()
    }
    return this.runFetchQueue(run)
  }

  protected fetchCodexOnly(o?: GatedFetchOptions): Promise<void> {
    const run: FetchCycle = (s) =>
      this.runFetchCodexOnlyCycle(s, { allowDisabled: o?.allowDisabled ?? false })
    return this.fetchGatedProvider('codexOnlyFetchQueued', run, o)
  }

  protected fetchClaudeOnly(options?: GatedFetchOptions): Promise<void> {
    const requestedAt = options?.requestedAt ?? (options?.force ? Date.now() : undefined)
    const o = { force: false, explicit: false, allowDisabled: false, ...options, requestedAt }
    const run: FetchCycle = (s) => this.runFetchClaudeOnlyCycle(s, o)
    return this.fetchGatedProvider('claudeOnlyFetchQueued', run, options)
  }

  private fetchQueuedProvider(
    flag: BooleanQueuedFlag,
    run: FetchCycle,
    force?: boolean
  ): Promise<void> {
    if (this.isFetching) {
      if (force) {
        this[flag] = true
        return this.waitForFetchIdle()
      }
      return Promise.resolve()
    }
    return this.runFetchQueue(run)
  }

  protected fetchGrokOnly(options?: { force?: boolean }): Promise<void> {
    return this.fetchQueuedProvider(
      'grokOnlyFetchQueued',
      (s) => this.runFetchGrokOnlyCycle(s, { force: options?.force ?? false }),
      options?.force
    )
  }

  protected fetchKimiOnly(options?: { force?: boolean; allowDisabled?: boolean }): Promise<void> {
    return this.fetchGatedProvider(
      'kimiOnlyFetchQueued',
      (s) => this.runFetchKimiOnlyCycle(s, { allowDisabled: options?.allowDisabled ?? false }),
      options
    )
  }

  protected fetchCursorOnly(options?: { force?: boolean }): Promise<void> {
    return this.fetchQueuedProvider(
      'cursorOnlyFetchQueued',
      (s) => this.runFetchCursorOnlyCycle(s, { force: options?.force ?? false }),
      options?.force
    )
  }

  protected fetchCopilotOnly(options?: { force?: boolean }): Promise<void> {
    return this.fetchQueuedProvider(
      'copilotOnlyFetchQueued',
      (s) => this.runFetchCopilotOnlyCycle(s, { force: options?.force ?? false }),
      options?.force
    )
  }

  protected fetchOpenCodeGoOnly(options?: { force?: boolean }): Promise<void> {
    return this.fetchQueuedProvider(
      'openCodeGoOnlyFetchQueued',
      (s) => this.runFetchOpenCodeGoOnlyCycle(s, { force: options?.force ?? false }),
      options?.force
    )
  }

  protected fetchZcodeOnly(options?: { force?: boolean }): Promise<void> {
    return this.fetchQueuedProvider(
      'zcodeOnlyFetchQueued',
      (s) => this.runFetchZcodeOnlyCycle(s, { force: options?.force ?? false }),
      options?.force
    )
  }

  protected fetchDeepSeekOnly(options?: { force?: boolean }): Promise<void> {
    return this.fetchQueuedProvider(
      'deepseekOnlyFetchQueued',
      (s) => this.runFetchDeepSeekOnlyCycle(s, { force: options?.force ?? false }),
      options?.force
    )
  }

  protected async fetchAntigravityOnly(
    options?: readingFetch.AntigravityFetchOptions
  ): Promise<void> {
    const allowDisabled = options?.allowDisabled === true
    if (!allowDisabled && !this.isProviderUsageEnabled('antigravity')) {
      const disabledSnapshot = providerDisabledUsageSnapshot('antigravity')
      if (this.state.antigravity !== disabledSnapshot) {
        this.updateState({ ...this.state, antigravity: disabledSnapshot })
      }
      return
    }
    if (this.isAntigravityFetching) {
      if (options?.force) {
        this.antigravityFetchQueued = readingFetch.mergeAntigravityQueuedFetch(
          this.antigravityFetchQueued,
          { force: true, allowDisabled, origin: options.origin }
        )
        return this.waitForAntigravityFetchIdle()
      }
      if (this.antigravityInFlightAborted) {
        this.antigravityFetchQueued ??= { force: false, origin: options?.origin }
      }
      return
    }
    return this.runAntigravityFetchQueue({ ...options, force: options?.force ?? false })
  }

  protected isWithinRefetchLimit(since: number): boolean {
    const elapsed = Date.now() - since
    return elapsed >= 0 && elapsed < MIN_REFETCH_MS
  }

  private async runAntigravityFetchQueue(
    first: readingFetch.AntigravityQueuedFetch
  ): Promise<void> {
    this.isAntigravityFetching = true
    try {
      if (this.inactiveAntigravityQueue.inFlight) {
        await this.inactiveAntigravityQueue.inFlight.catch(() => {})
      }
      this.isAntigravityCycleRunning = true
      let next: readingFetch.AntigravityQueuedFetch | null = first
      while (next && !this.publicationStopped) {
        this.antigravityInFlightAborted = false
        const signal = this.antigravityUsageAbortController.signal
        const current = next
        await readingFetch.runWithAntigravityOriginProbeMode(
          current.origin,
          this.antigravityFetchTarget,
          () => this.runFetchAntigravityOnlyCycle(signal, current)
        )
        if (this.publicationStopped) {
          break
        }
        next = this.antigravityFetchQueued
        this.antigravityFetchQueued = null
      }
    } finally {
      this.isAntigravityCycleRunning = false
      this.isAntigravityFetching = false
      this.antigravityInFlightAborted = false
      // A request queued after stop() or before a throw would otherwise strand its waiters.
      this.antigravityFetchQueued = null
      this.resolveAntigravityFetchIdleWaiters()
      this.onFetchQueueSettled()
    }
  }

  private async runFetchQueue(first: FetchCycle): Promise<void> {
    this.isFetching = true
    this.inactiveClaudeCoord.explicitRunId += 1
    try {
      let cycle: FetchCycle | null = first
      while (cycle) {
        const signal = await this.runWithFetchAbortSignal(cycle)
        if (signal.aborted) {
          break
        }
        // Re-read every flag after each cycle: a request can queue while any cycle runs.
        cycle = this.takeQueuedFetchCycle()
      }
      this.fetchThrewAt = 0
    } catch (error) {
      this.fetchThrewAt = Date.now()
      const waiters = this.fetchIdleWaiters
      this.fetchIdleWaiters = []
      for (const { reject } of waiters) {
        reject(error)
      }
      throw error
    } finally {
      this.isFetching = false
      // A request queued after stop() or before a throw would otherwise strand its waiters.
      this.clearSharedQueuedFetches()
      this.resolveFetchIdleWaiters()
      this.onFetchQueueSettled()
    }
  }

  private takeQueuedFetchCycle(): FetchCycle | null {
    if (this.fullFetchQueued) {
      const options = this.fullFetchQueued
      this.fullFetchQueued = null
      if (options.force || options.explicit || !options.scheduled || this.shouldBackgroundPoll()) {
        return (signal) => this.runFetchAllCycle(signal, options)
      }
    }
    if (this.codexOnlyFetchQueued) {
      const { allowDisabled } = this.codexOnlyFetchQueued
      this.codexOnlyFetchQueued = false
      return (signal) => this.runFetchCodexOnlyCycle(signal, { allowDisabled })
    }
    if (this.claudeOnlyFetchQueued) {
      const q = this.claudeOnlyFetchQueued
      this.claudeOnlyFetchQueued = false
      const o = cf.matchesClaudeQueueScope(q, this.claudeScope()) ? q : { allowDisabled: false }
      return (signal) => this.runFetchClaudeOnlyCycle(signal, { force: true, ...o })
    }
    if (this.kimiOnlyFetchQueued) {
      const { allowDisabled } = this.kimiOnlyFetchQueued
      this.kimiOnlyFetchQueued = false
      this.missingKimiFetchQueued = false
      return (signal) => this.runFetchKimiOnlyCycle(signal, { allowDisabled })
    }
    const booleanQueued: readonly [BooleanQueuedFlag, FetchCycle][] = [
      ['grokOnlyFetchQueued', (s) => this.runFetchGrokOnlyCycle(s, { force: true })],
      ['cursorOnlyFetchQueued', (s) => this.runFetchCursorOnlyCycle(s, { force: true })],
      ['copilotOnlyFetchQueued', (s) => this.runFetchCopilotOnlyCycle(s, { force: true })],
      ['openCodeGoOnlyFetchQueued', (s) => this.runFetchOpenCodeGoOnlyCycle(s, { force: true })],
      ['zcodeOnlyFetchQueued', (s) => this.runFetchZcodeOnlyCycle(s, { force: true })],
      ['deepseekOnlyFetchQueued', (s) => this.runFetchDeepSeekOnlyCycle(s, { force: true })]
    ]
    for (const [flag, run] of booleanQueued) {
      if (this[flag]) {
        this[flag] = false
        return run
      }
    }
    if (this.missingKimiFetchQueued) {
      this.missingKimiFetchQueued = false
      if (this.canRunQueuedKimiFetch()) {
        return (signal) => this.runFetchKimiOnlyCycle(signal)
      }
    }
    return null
  }

  // prettier-ignore
  setMiniMaxConfigResolver(resolver: () => MiniMaxRateLimitConfig | Promise<MiniMaxRateLimitConfig>): void { this.miniMaxConfigResolver = resolver }
  // prettier-ignore
  setZcodePlanConfigResolver(resolver: () => ZcodePlanRateLimitConfig | Promise<ZcodePlanRateLimitConfig>): void { this.zcodePlanConfigResolver = resolver }
  // prettier-ignore
  setDeepSeekConfigResolver(resolver: () => DeepSeekRateLimitConfig | Promise<DeepSeekRateLimitConfig>): void { this.deepSeekConfigResolver = resolver }
  // prettier-ignore
  async refreshDeepSeek(): Promise<RateLimitState> { await this.fetchDeepSeekOnly({ force: true }); return this.getState() }
}
