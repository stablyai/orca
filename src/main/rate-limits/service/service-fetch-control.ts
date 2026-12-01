import { RateLimitServiceState } from './service-state'

export abstract class RateLimitServiceFetchControl extends RateLimitServiceState {
  protected waitForFetchIdle(): Promise<void> {
    if (
      !this.isFetching &&
      !this.fullFetchQueued &&
      !this.codexOnlyFetchQueued &&
      !this.claudeOnlyFetchQueued &&
      !this.grokOnlyFetchQueued &&
      !this.cursorOnlyFetchQueued &&
      !this.openCodeGoOnlyFetchQueued &&
      !this.zcodeOnlyFetchQueued
    ) {
      return Promise.resolve()
    }
    // Explicit refresh waits for its queued follow-up cycle so loading cannot stop at the earlier poll.
    return new Promise((resolve) => {
      this.fetchIdleResolvers.push(resolve)
    })
  }

  protected resolveFetchIdleWaiters(): void {
    if (
      this.isFetching ||
      this.fullFetchQueued ||
      this.codexOnlyFetchQueued ||
      this.claudeOnlyFetchQueued ||
      this.grokOnlyFetchQueued ||
      this.cursorOnlyFetchQueued ||
      this.openCodeGoOnlyFetchQueued ||
      this.zcodeOnlyFetchQueued
    ) {
      return
    }
    const resolvers = this.fetchIdleResolvers
    this.fetchIdleResolvers = []
    for (const resolve of resolvers) {
      resolve()
    }
  }

  protected waitForAntigravityFetchIdle(): Promise<void> {
    if (!this.isAntigravityFetching && !this.antigravityFetchQueued) {
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      this.antigravityFetchIdleResolvers.push(resolve)
    })
  }

  protected resolveAntigravityFetchIdleWaiters(): void {
    if (this.isAntigravityFetching || this.antigravityFetchQueued) {
      return
    }
    const resolvers = this.antigravityFetchIdleResolvers
    this.antigravityFetchIdleResolvers = []
    for (const resolve of resolvers) {
      resolve()
    }
  }

  protected abortAntigravityUsageFetch(): void {
    this.antigravityUsageAbortController.abort()
    this.antigravityUsageAbortController = new AbortController()
    this.antigravityFetchQueued = null
    this.antigravityFetchStartedAt = 0
  }

  protected beginFetchCycle(): AbortController {
    const controller = new AbortController()
    this.activeFetchAbortControllers.add(controller)
    return controller
  }

  protected finishFetchCycle(controller: AbortController): void {
    this.activeFetchAbortControllers.delete(controller)
  }

  protected async runWithFetchAbortSignal(
    fn: (signal: AbortSignal) => Promise<void>
  ): Promise<AbortSignal> {
    const controller = this.beginFetchCycle()
    try {
      await fn(controller.signal)
      return controller.signal
    } finally {
      this.finishFetchCycle(controller)
    }
  }

  protected abortActiveFetchCycle(): void {
    for (const controller of this.activeFetchAbortControllers) {
      controller.abort()
    }
    this.activeFetchAbortControllers.clear()
    this.abortAntigravityUsageFetch()
  }

  protected clearQueuedFetches(): void {
    this.fullFetchQueued = null
    this.codexOnlyFetchQueued = false
    this.claudeOnlyFetchQueued = false
    this.grokOnlyFetchQueued = false
    this.cursorOnlyFetchQueued = false
    this.openCodeGoOnlyFetchQueued = false
    this.zcodeOnlyFetchQueued = false
    this.antigravityFetchQueued = null
  }

  protected resolveAndClearFetchIdleWaiters(): void {
    const resolvers = this.fetchIdleResolvers
    this.fetchIdleResolvers = []
    for (const resolve of resolvers) {
      resolve()
    }
    const antigravityResolvers = this.antigravityFetchIdleResolvers
    this.antigravityFetchIdleResolvers = []
    for (const resolve of antigravityResolvers) {
      resolve()
    }
  }
}
