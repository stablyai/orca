import { RateLimitServicePublication } from './service-publication'
import type {
  DeepSeekRateLimitConfig,
  GeminiCliOAuthEnabledResolver,
  MiniMaxRateLimitConfig,
  OpenCodeGoRateLimitConfig,
  OpenRouterRateLimitConfig,
  ZcodePlanRateLimitConfig
} from './service-types'

export abstract class RateLimitServiceFetchControl extends RateLimitServicePublication {
  protected antigravityInFlightAborted = false

  protected isAntigravityLaneBusy(): boolean {
    return (
      this.isAntigravityFetching &&
      (!this.antigravityInFlightAborted || this.antigravityFetchQueued !== null)
    )
  }

  protected waitForFetchIdle(): Promise<void> {
    if (
      !this.isFetching &&
      !this.fullFetchQueued &&
      !this.codexOnlyFetchQueued &&
      !this.claudeOnlyFetchQueued &&
      !this.grokOnlyFetchQueued &&
      !this.kimiOnlyFetchQueued &&
      !this.cursorOnlyFetchQueued &&
      !this.copilotOnlyFetchQueued &&
      !this.openCodeGoOnlyFetchQueued &&
      !this.zcodeOnlyFetchQueued &&
      !this.deepseekOnlyFetchQueued &&
      !this.openrouterOnlyFetchQueued
    ) {
      return Promise.resolve()
    }
    // Explicit refresh waits for its queued follow-up cycle so loading cannot stop at the earlier poll.
    return new Promise((resolve, reject) => {
      this.fetchIdleWaiters.push({ resolve, reject })
    })
  }

  protected resolveFetchIdleWaiters(): void {
    if (
      this.isFetching ||
      this.fullFetchQueued ||
      this.codexOnlyFetchQueued ||
      this.claudeOnlyFetchQueued ||
      this.grokOnlyFetchQueued ||
      this.kimiOnlyFetchQueued ||
      this.cursorOnlyFetchQueued ||
      this.copilotOnlyFetchQueued ||
      this.openCodeGoOnlyFetchQueued ||
      this.zcodeOnlyFetchQueued ||
      this.deepseekOnlyFetchQueued ||
      this.openrouterOnlyFetchQueued
    ) {
      return
    }
    const waiters = this.fetchIdleWaiters
    this.fetchIdleWaiters = []
    for (const { resolve } of waiters) {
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
    if (this.isAntigravityFetching) {
      this.antigravityInFlightAborted = true
    }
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
    this.antigravityTargetUsageReads.abortAll()
  }

  protected clearQueuedFetches(): void {
    this.clearSharedQueuedFetches()
    this.antigravityFetchQueued = null
    this.inactiveClaudeQueuedForce?.deferred.resolve()
    this.inactiveClaudeQueuedForce = null
  }

  protected clearSharedQueuedFetches(): void {
    this.fullFetchQueued = null
    this.codexOnlyFetchQueued = false
    this.claudeOnlyFetchQueued = false
    this.grokOnlyFetchQueued = false
    this.kimiOnlyFetchQueued = false
    this.cursorOnlyFetchQueued = false
    this.copilotOnlyFetchQueued = false
    this.openCodeGoOnlyFetchQueued = false
    this.zcodeOnlyFetchQueued = false
    this.deepseekOnlyFetchQueued = false
    this.openrouterOnlyFetchQueued = false
  }

  protected resolveAndClearFetchIdleWaiters(): void {
    const waiters = this.fetchIdleWaiters
    this.fetchIdleWaiters = []
    for (const { resolve } of waiters) {
      resolve()
    }
    const antigravityResolvers = this.antigravityFetchIdleResolvers
    this.antigravityFetchIdleResolvers = []
    for (const resolve of antigravityResolvers) {
      resolve()
    }
  }

  setOpenCodeGoConfigResolver(
    resolver: () => OpenCodeGoRateLimitConfig,
    apiKeyResolver?: () => string | null | Promise<string | null>
  ): void {
    this.openCodeGoConfigResolver = resolver
    this.openCodeGoApiKeyResolver = apiKeyResolver ?? null
  }

  setMiniMaxConfigResolver(
    resolver: () => MiniMaxRateLimitConfig | Promise<MiniMaxRateLimitConfig>
  ): void {
    this.miniMaxConfigResolver = resolver
  }

  setZcodePlanConfigResolver(
    resolver: () => ZcodePlanRateLimitConfig | Promise<ZcodePlanRateLimitConfig>
  ): void {
    this.zcodePlanConfigResolver = resolver
  }

  setGeminiCliOAuthEnabledResolver(resolver: GeminiCliOAuthEnabledResolver): void {
    this.geminiCliOAuthEnabledResolver = resolver
  }

  setDeepSeekConfigResolver(
    resolver: () => DeepSeekRateLimitConfig | Promise<DeepSeekRateLimitConfig>
  ): void {
    this.deepSeekConfigResolver = resolver
  }

  setOpenRouterConfigResolver(
    resolver: () => OpenRouterRateLimitConfig | Promise<OpenRouterRateLimitConfig>
  ): void {
    this.openRouterConfigResolver = resolver
  }
}
