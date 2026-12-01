import { RateLimitServiceExplicitProviderCycles } from './service-explicit-provider-cycles'

type FetchCycle = (signal: AbortSignal) => Promise<void>

export abstract class RateLimitServiceFetchQueue extends RateLimitServiceExplicitProviderCycles {
  protected async fetchAll(options?: { force?: boolean }): Promise<void> {
    if (this.isFetching) {
      if (options?.force) {
        this.fullFetchQueued = { force: true }
        return this.waitForFetchIdle()
      }
      return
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
        this.codexOnlyFetchQueued = true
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
        this.claudeOnlyFetchQueued = true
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

  protected async fetchGrokOnly(options?: { force?: boolean }): Promise<void> {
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

  protected async fetchCursorOnly(options?: { force?: boolean }): Promise<void> {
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

  protected async fetchOpenCodeGoOnly(options?: { force?: boolean }): Promise<void> {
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

  protected async fetchZcodeOnly(options?: { force?: boolean }): Promise<void> {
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

  protected async fetchAntigravityOnly(options?: { force?: boolean }): Promise<void> {
    if (this.isFetching) {
      if (options?.force) {
        this.antigravityOnlyFetchQueued = true
        return this.waitForFetchIdle()
      }
      return
    }
    return this.runFetchQueue((signal) =>
      this.runFetchAntigravityOnlyCycle(signal, { force: options?.force ?? false })
    )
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
    } finally {
      this.isFetching = false
      this.resolveFetchIdleWaiters()
    }
  }

  private takeQueuedFetchCycle(): FetchCycle | null {
    if (this.fullFetchQueued) {
      const options = this.fullFetchQueued
      this.fullFetchQueued = null
      return (signal) => this.runFetchAllCycle(signal, options)
    }
    if (this.codexOnlyFetchQueued) {
      this.codexOnlyFetchQueued = false
      return (signal) => this.runFetchCodexOnlyCycle(signal)
    }
    if (this.claudeOnlyFetchQueued) {
      this.claudeOnlyFetchQueued = false
      return (signal) => this.runFetchClaudeOnlyCycle(signal, { force: true })
    }
    if (this.grokOnlyFetchQueued) {
      this.grokOnlyFetchQueued = false
      return (signal) => this.runFetchGrokOnlyCycle(signal, { force: true })
    }
    if (this.cursorOnlyFetchQueued) {
      this.cursorOnlyFetchQueued = false
      return (signal) => this.runFetchCursorOnlyCycle(signal, { force: true })
    }
    if (this.openCodeGoOnlyFetchQueued) {
      this.openCodeGoOnlyFetchQueued = false
      return (signal) => this.runFetchOpenCodeGoOnlyCycle(signal, { force: true })
    }
    if (this.zcodeOnlyFetchQueued) {
      this.zcodeOnlyFetchQueued = false
      return (signal) => this.runFetchZcodeOnlyCycle(signal, { force: true })
    }
    if (this.antigravityOnlyFetchQueued) {
      this.antigravityOnlyFetchQueued = false
      return (signal) => this.runFetchAntigravityOnlyCycle(signal, { force: true })
    }
    return null
  }
}
