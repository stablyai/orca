import { RateLimitServiceExplicitProviderCycles } from './service-explicit-provider-cycles'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import { MIN_REFETCH_MS } from './service-types'

type FetchCycle = (signal: AbortSignal) => Promise<void>

export abstract class RateLimitServiceFetchQueue extends RateLimitServiceExplicitProviderCycles {
  protected onFetchQueueSettled(): void {}

  protected async fetchAll(options?: { force?: boolean; startedAt?: number }): Promise<void> {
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
      if (options?.force) {
        this.fullFetchQueued = { force: true }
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
    return this.runFetchQueue((signal) =>
      this.runFetchAllCycle(signal, { force: options?.force ?? false })
    )
  }

  protected async fetchCodexOnly(options?: {
    force?: boolean
    allowDisabled?: boolean
  }): Promise<void> {
    if (this.isFetching) {
      if (options?.force) {
        if (this.codexOnlyFetchQueued !== 'allow-disabled') {
          this.codexOnlyFetchQueued = options.allowDisabled ? 'allow-disabled' : 'gated'
        }
        return this.waitForFetchIdle()
      }
      return
    }
    return this.runFetchQueue((signal) =>
      this.runFetchCodexOnlyCycle(signal, { allowDisabled: options?.allowDisabled ?? false })
    )
  }

  protected async fetchClaudeOnly(options?: {
    force?: boolean
    allowDisabled?: boolean
  }): Promise<void> {
    if (this.isFetching) {
      if (options?.force) {
        if (this.claudeOnlyFetchQueued !== 'allow-disabled') {
          this.claudeOnlyFetchQueued = options.allowDisabled ? 'allow-disabled' : 'gated'
        }
        return this.waitForFetchIdle()
      }
      return
    }
    return this.runFetchQueue((signal) =>
      this.runFetchClaudeOnlyCycle(signal, {
        force: options?.force ?? false,
        allowDisabled: options?.allowDisabled ?? false
      })
    )
  }

  private queueSimpleSingleFetch(
    key:
      | 'grokOnlyFetchQueued'
      | 'cursorOnlyFetchQueued'
      | 'copilotOnlyFetchQueued'
      | 'openCodeGoOnlyFetchQueued'
      | 'zcodeOnlyFetchQueued'
      | 'deepseekOnlyFetchQueued'
      | 'openrouterOnlyFetchQueued',
    run: (signal: AbortSignal, force: boolean) => Promise<void>,
    options?: { force?: boolean }
  ): Promise<void> {
    if (this.isFetching) {
      if (options?.force) {
        this[key] = true
        return this.waitForFetchIdle()
      }
      return Promise.resolve()
    }
    return this.runFetchQueue((signal) => run(signal, options?.force ?? false))
  }

  protected fetchGrokOnly(options?: { force?: boolean }): Promise<void> {
    return this.queueSimpleSingleFetch(
      'grokOnlyFetchQueued',
      (signal, force) => this.runFetchGrokOnlyCycle(signal, { force }),
      options
    )
  }

  protected async fetchKimiOnly(options?: {
    force?: boolean
    allowDisabled?: boolean
  }): Promise<void> {
    if (this.isFetching) {
      if (options?.force) {
        if (this.kimiOnlyFetchQueued !== 'allow-disabled') {
          this.kimiOnlyFetchQueued = options.allowDisabled ? 'allow-disabled' : 'gated'
        }
        return this.waitForFetchIdle()
      }
      return
    }
    return this.runFetchQueue((signal) =>
      this.runFetchKimiOnlyCycle(signal, { allowDisabled: options?.allowDisabled ?? false })
    )
  }

  protected fetchCursorOnly(options?: { force?: boolean }): Promise<void> {
    return this.queueSimpleSingleFetch(
      'cursorOnlyFetchQueued',
      (signal, force) => this.runFetchCursorOnlyCycle(signal, { force }),
      options
    )
  }

  protected fetchCopilotOnly(options?: { force?: boolean }): Promise<void> {
    return this.queueSimpleSingleFetch(
      'copilotOnlyFetchQueued',
      (signal, force) => this.runFetchCopilotOnlyCycle(signal, { force }),
      options
    )
  }

  protected fetchOpenCodeGoOnly(options?: { force?: boolean }): Promise<void> {
    return this.queueSimpleSingleFetch(
      'openCodeGoOnlyFetchQueued',
      (signal, force) => this.runFetchOpenCodeGoOnlyCycle(signal, { force }),
      options
    )
  }

  protected fetchZcodeOnly(options?: { force?: boolean }): Promise<void> {
    return this.queueSimpleSingleFetch(
      'zcodeOnlyFetchQueued',
      (signal, force) => this.runFetchZcodeOnlyCycle(signal, { force }),
      options
    )
  }

  protected fetchDeepSeekOnly(options?: { force?: boolean }): Promise<void> {
    return this.queueSimpleSingleFetch(
      'deepseekOnlyFetchQueued',
      (signal, force) => this.runFetchPrepaidOnlyCycle('deepseek', signal, { force }),
      options
    )
  }

  protected fetchOpenRouterOnly(options?: { force?: boolean }): Promise<void> {
    return this.queueSimpleSingleFetch(
      'openrouterOnlyFetchQueued',
      (signal, force) => this.runFetchPrepaidOnlyCycle('openrouter', signal, { force }),
      options
    )
  }

  protected async fetchAntigravityOnly(options?: {
    force?: boolean
    allowDisabled?: boolean
  }): Promise<void> {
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
        this.antigravityFetchQueued = {
          force: true,
          allowDisabled: this.antigravityFetchQueued?.allowDisabled || allowDisabled
        }
        return this.waitForAntigravityFetchIdle()
      }
      if (this.antigravityInFlightAborted) {
        this.antigravityFetchQueued ??= { force: false }
      }
      return
    }
    return this.runAntigravityFetchQueue({ force: options?.force ?? false, allowDisabled })
  }

  protected isWithinRefetchLimit(since: number): boolean {
    const elapsed = Date.now() - since
    return elapsed >= 0 && elapsed < MIN_REFETCH_MS
  }

  private async runAntigravityFetchQueue(first: {
    force: boolean
    allowDisabled?: boolean
  }): Promise<void> {
    this.isAntigravityFetching = true
    try {
      let next: { force: boolean; allowDisabled?: boolean } | null = first
      while (next && !this.publicationStopped) {
        this.antigravityInFlightAborted = false
        const signal = this.antigravityUsageAbortController.signal
        await this.runFetchAntigravityOnlyCycle(signal, next)
        if (this.publicationStopped) {
          break
        }
        next = this.antigravityFetchQueued
        this.antigravityFetchQueued = null
      }
    } finally {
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
      return (signal) => this.runFetchAllCycle(signal, options)
    }
    if (this.codexOnlyFetchQueued) {
      const allowDisabled = this.codexOnlyFetchQueued === 'allow-disabled'
      this.codexOnlyFetchQueued = false
      return (signal) => this.runFetchCodexOnlyCycle(signal, { allowDisabled })
    }
    if (this.claudeOnlyFetchQueued) {
      const allowDisabled = this.claudeOnlyFetchQueued === 'allow-disabled'
      this.claudeOnlyFetchQueued = false
      return (signal) => this.runFetchClaudeOnlyCycle(signal, { force: true, allowDisabled })
    }
    if (this.grokOnlyFetchQueued) {
      this.grokOnlyFetchQueued = false
      return (signal) => this.runFetchGrokOnlyCycle(signal, { force: true })
    }
    if (this.kimiOnlyFetchQueued) {
      const allowDisabled = this.kimiOnlyFetchQueued === 'allow-disabled'
      this.kimiOnlyFetchQueued = false
      return (signal) => this.runFetchKimiOnlyCycle(signal, { allowDisabled })
    }
    if (this.cursorOnlyFetchQueued) {
      this.cursorOnlyFetchQueued = false
      return (signal) => this.runFetchCursorOnlyCycle(signal, { force: true })
    }
    if (this.copilotOnlyFetchQueued) {
      this.copilotOnlyFetchQueued = false
      return (signal) => this.runFetchCopilotOnlyCycle(signal, { force: true })
    }
    if (this.openCodeGoOnlyFetchQueued) {
      this.openCodeGoOnlyFetchQueued = false
      return (signal) => this.runFetchOpenCodeGoOnlyCycle(signal, { force: true })
    }
    if (this.zcodeOnlyFetchQueued) {
      this.zcodeOnlyFetchQueued = false
      return (signal) => this.runFetchZcodeOnlyCycle(signal, { force: true })
    }
    if (this.deepseekOnlyFetchQueued) {
      this.deepseekOnlyFetchQueued = false
      return (signal) => this.runFetchPrepaidOnlyCycle('deepseek', signal, { force: true })
    }
    if (this.openrouterOnlyFetchQueued) {
      this.openrouterOnlyFetchQueued = false
      return (signal) => this.runFetchPrepaidOnlyCycle('openrouter', signal, { force: true })
    }
    return null
  }
}
