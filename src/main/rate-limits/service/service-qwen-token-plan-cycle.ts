import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import { RateLimitServiceProviderCycles } from './service-provider-cycles'
import { settleSiblingProviderResult } from './service-sibling-provider-result'
import {
  fetchQwenTokenPlanFromConfig,
  hashQwenTokenPlanConfig,
  resolveQwenTokenPlanCycleState,
  startQwenTokenPlanUsageFetch
} from './service-qwen-token-plan-usage-fetch'
import type { QwenTokenPlanRateLimitConfig } from './service-types'

export abstract class RateLimitServiceQwenTokenPlanCycle extends RateLimitServiceProviderCycles {
  setQwenTokenPlanConfigResolver(
    resolver: () => QwenTokenPlanRateLimitConfig | Promise<QwenTokenPlanRateLimitConfig>
  ): void {
    this.qwenTokenPlanConfigResolver = resolver
  }

  invalidateDeepSeekCredentialState(): void {
    this.providerUsageGate.clearSuspendedReading('deepseek')
    this.deepseekFetchGeneration += 1
    this.updateState({
      ...this.state,
      deepseek: this.isProviderUsageEnabled('deepseek')
        ? this.withFetchingStatus(null, 'deepseek')
        : providerDisabledUsageSnapshot('deepseek')
    })
  }

  invalidateQwenTokenPlanCredentialState(): void {
    this.providerUsageGate.clearSuspendedReading('qwen-token-plan')
    this.qwenTokenPlanFetchGeneration += 1
    // Clear before an old-cookie fetch can return.
    this.updateState({
      ...this.state,
      qwenTokenPlan: this.isProviderUsageEnabled('qwen-token-plan')
        ? this.withFetchingStatus(null, 'qwen-token-plan')
        : providerDisabledUsageSnapshot('qwen-token-plan')
    })
  }

  /** The Token Plan fetch runs beside a full cycle and publishes once the cycle's own batch has. */
  protected override async runFetchAllCycle(
    signal: AbortSignal,
    options?: { force?: boolean }
  ): Promise<void> {
    const beforeFetch = this.state.qwenTokenPlan
    const providerSignal = this.providerUsageAbortSignal('qwen-token-plan')
    const cycle = new AbortController()
    const task = startQwenTokenPlanUsageFetch({
      signal: AbortSignal.any([signal, providerSignal, cycle.signal]),
      enabled: this.isProviderUsageEnabled('qwen-token-plan'),
      rateLimitedUntilMs: options?.force ? undefined : beforeFetch?.usageMetadata?.retryAtMs,
      previous: beforeFetch,
      resolveConfig: () => this.resolveQwenTokenPlanConfig(),
      getGeneration: () => this.qwenTokenPlanFetchGeneration,
      getLastConfigHash: () => this.lastQwenTokenPlanConfigHash,
      onConfigChanged: (nextHash) => {
        this.lastQwenTokenPlanConfigHash = nextHash
        this.qwenTokenPlanFetchGeneration += 1
      },
      withFetchingStatus: (prev) => this.withFetchingStatus(prev, 'qwen-token-plan'),
      onBeforeFetch: (qwenTokenPlan) => this.updateState({ ...this.state, qwenTokenPlan }),
      getCurrent: () => this.state.qwenTokenPlan
    })
    let cycleFinished = false
    try {
      await super.runFetchAllCycle(signal, options)
      cycleFinished = true
    } finally {
      if (signal.aborted || !cycleFinished) {
        cycle.abort()
      }
      if (!cycleFinished) {
        await task.promise.catch(() => undefined)
        task.restoreIfAborted()
      }
    }
    const fetched = await task.promise
    if (signal.aborted) {
      task.restoreIfAborted()
      return
    }
    const qwenTokenPlan = resolveQwenTokenPlanCycleState({
      enabledNow: this.isProviderUsageEnabled('qwen-token-plan'),
      aborted: providerSignal.aborted,
      currentGeneration: this.qwenTokenPlanFetchGeneration,
      fetchGeneration: fetched.generation,
      configChanged: fetched.configChanged,
      skipped: fetched.skipped,
      settled: fetched.settled,
      beforeFetch,
      current: this.state.qwenTokenPlan,
      applyStalePolicy: (fresh, prev) => this.applyStalePolicy(fresh, prev),
      onSettled: (reading) => this.trackActiveFailureStreak('qwen-token-plan', reading)
    })
    this.updateState({ ...this.state, qwenTokenPlan })
  }

  protected async runFetchQwenTokenPlanOnlyCycle(
    signal: AbortSignal,
    options?: { force?: boolean }
  ): Promise<void> {
    if (signal.aborted || (!options?.force && !this.isProviderUsageEnabled('qwen-token-plan'))) {
      return
    }
    const providerSignal = this.providerUsageAbortSignal('qwen-token-plan')
    const fetchSignal = options?.force ? signal : AbortSignal.any([signal, providerSignal])
    const genAtStart = this.qwenTokenPlanFetchGeneration
    const resolved = await this.resolveQwenTokenPlanConfig()
    const stillValid = () =>
      !signal.aborted &&
      (options?.force ||
        (!providerSignal.aborted && this.isProviderUsageEnabled('qwen-token-plan')))
    if (!stillValid() || genAtStart !== this.qwenTokenPlanFetchGeneration) {
      return
    }
    const nextHash = hashQwenTokenPlanConfig(resolved)
    const configChanged = nextHash !== this.lastQwenTokenPlanConfigHash
    if (configChanged) {
      this.lastQwenTokenPlanConfigHash = nextHash
      this.qwenTokenPlanFetchGeneration += 1
    }
    const generation = this.qwenTokenPlanFetchGeneration
    const previous = this.state.qwenTokenPlan
    this.updateState({
      ...this.state,
      qwenTokenPlan: this.withFetchingStatus(configChanged ? null : previous, 'qwen-token-plan')
    })
    const settled = await fetchQwenTokenPlanFromConfig(resolved, fetchSignal)
    if (!stillValid() || generation !== this.qwenTokenPlanFetchGeneration) {
      return
    }
    const qwenTokenPlan = settleSiblingProviderResult('qwen-token-plan', settled)
    this.trackActiveFailureStreak('qwen-token-plan', qwenTokenPlan)
    this.updateState({
      ...this.state,
      qwenTokenPlan: configChanged ? qwenTokenPlan : this.applyStalePolicy(qwenTokenPlan, previous)
    })
  }
}
