import { RateLimitServiceAntigravityFetchQueue } from './service-antigravity-fetch-queue'

type FetchCycle = (signal: AbortSignal) => Promise<void>

export abstract class RateLimitServiceFetchQueue extends RateLimitServiceAntigravityFetchQueue {
  protected async fetchAll(options?: {
    force?: boolean
    startedAt?: number
    explicit?: boolean
  }): Promise<void> {
    if (this.providerUsageGate.isPaused() && !options?.explicit) {
      return
    }
    // Antigravity runs on its own lane so slow `agy` CLI probes never serialize other providers.
    // A busy shared lane makes every focus event plan a full fetch; don't spawn agy for each one.
    if (
      options?.force ||
      !this.isFetching ||
      !this.isWithinRefetchLimit(this.antigravityFetchStartedAt)
    ) {
      void this.fetchAntigravityOnly({
        force: options?.force ?? false,
        explicit: options?.explicit
      }).catch(() => {})
    }
    if (this.isFetching) {
      if (options?.force) {
        this.fullFetchQueued = {
          force: true,
          explicit: options.explicit || this.fullFetchQueued?.explicit
        }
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
    return this.runFetchQueue((signal) => this.runFetchAllCycle(signal, options))
  }

  protected async fetchCodexOnly(options?: {
    force?: boolean
    allowDisabled?: boolean
    explicit?: boolean
  }): Promise<void> {
    if (this.providerUsageGate.isPaused() && !options?.explicit) {
      return
    }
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
    explicit?: boolean
  }): Promise<void> {
    if (this.providerUsageGate.isPaused() && !options?.explicit) {
      return
    }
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

  protected async fetchGrokOnly(options?: { force?: boolean; explicit?: boolean }): Promise<void> {
    if (this.providerUsageGate.isPaused() && !options?.explicit) {
      return
    }
    if (this.isFetching) {
      if (options?.force) {
        this.grokOnlyFetchQueued = true
        return this.waitForFetchIdle()
      }
      return
    }
    return this.runFetchQueue((signal) =>
      this.runFetchGrokOnlyCycle(signal, { force: options?.force ?? false })
    )
  }

  protected async fetchKimiOnly(options?: {
    force?: boolean
    allowDisabled?: boolean
    explicit?: boolean
  }): Promise<void> {
    if (this.providerUsageGate.isPaused() && !options?.explicit) {
      return
    }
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

  protected async fetchCursorOnly(options?: {
    force?: boolean
    explicit?: boolean
  }): Promise<void> {
    if (this.providerUsageGate.isPaused() && !options?.explicit) {
      return
    }
    if (this.isFetching) {
      if (options?.force) {
        this.cursorOnlyFetchQueued = true
        return this.waitForFetchIdle()
      }
      return
    }
    return this.runFetchQueue((signal) =>
      this.runFetchCursorOnlyCycle(signal, { force: options?.force ?? false })
    )
  }

  protected async fetchCopilotOnly(options?: {
    force?: boolean
    explicit?: boolean
  }): Promise<void> {
    if (this.providerUsageGate.isPaused() && !options?.explicit) {
      return
    }
    if (this.isFetching) {
      if (options?.force) {
        this.copilotOnlyFetchQueued = true
        return this.waitForFetchIdle()
      }
      return
    }
    return this.runFetchQueue((signal) =>
      this.runFetchCopilotOnlyCycle(signal, { force: options?.force ?? false })
    )
  }

  protected async fetchOpenCodeGoOnly(options?: {
    force?: boolean
    explicit?: boolean
  }): Promise<void> {
    if (this.providerUsageGate.isPaused() && !options?.explicit) {
      return
    }
    if (this.isFetching) {
      if (options?.force) {
        this.openCodeGoOnlyFetchQueued = true
        return this.waitForFetchIdle()
      }
      return
    }
    return this.runFetchQueue((signal) =>
      this.runFetchOpenCodeGoOnlyCycle(signal, { force: options?.force ?? false })
    )
  }

  protected async fetchZcodeOnly(options?: { force?: boolean; explicit?: boolean }): Promise<void> {
    if (this.providerUsageGate.isPaused() && !options?.explicit) {
      return
    }
    if (this.isFetching) {
      if (options?.force) {
        this.zcodeOnlyFetchQueued = true
        return this.waitForFetchIdle()
      }
      return
    }
    return this.runFetchQueue((signal) =>
      this.runFetchZcodeOnlyCycle(signal, { force: options?.force ?? false })
    )
  }

  protected async fetchDeepSeekOnly(options?: {
    force?: boolean
    explicit?: boolean
  }): Promise<void> {
    if (this.providerUsageGate.isPaused() && !options?.explicit) {
      return
    }
    if (this.isFetching) {
      if (options?.force) {
        this.deepseekOnlyFetchQueued = true
        return this.waitForFetchIdle()
      }
      return
    }
    return this.runFetchQueue((signal) =>
      this.runFetchDeepSeekOnlyCycle(signal, { force: options?.force ?? false })
    )
  }

  private async runFetchQueue(first: FetchCycle): Promise<void> {
    this.isFetching = true
    try {
      let cycle: FetchCycle | null = first
      while (cycle) {
        const signal = await this.runWithFetchAbortSignal(cycle)
        if (signal.aborted && this.publicationStopped) {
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
      return (signal) => this.runFetchDeepSeekOnlyCycle(signal, { force: true })
    }
    return null
  }
}
