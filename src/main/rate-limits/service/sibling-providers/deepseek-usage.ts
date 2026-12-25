import {
  fetchDeepSeekFromConfig,
  hashDeepSeekConfig,
  resolveDeepSeekCycleState,
  startDeepSeekUsageFetch
} from '../service-deepseek-usage-fetch'
import { settleSiblingProviderResult } from '../service-sibling-provider-result'
import type {
  DeepSeekRateLimitConfig,
  DeepSeekResolvedConfig,
  FullFetchOptions
} from '../service-types'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { errorMessage } from '../../../../shared/errors/error-message'
import { pendingOrDisabledSnapshot, type SiblingProviderHost } from './sibling-provider-host'
import { UsageConfigGeneration } from './usage-config-generation'

export class DeepSeekUsage {
  configResolver: (() => DeepSeekRateLimitConfig | Promise<DeepSeekRateLimitConfig>) | null = null
  readonly generation = new UsageConfigGeneration()

  constructor(
    private readonly host: Pick<
      SiblingProviderHost,
      | 'applyStalePolicy'
      | 'currentState'
      | 'isProviderUsageEnabled'
      | 'providerUsageAbortSignal'
      | 'providerUsageGate'
      | 'trackActiveFailureStreak'
      | 'updateState'
      | 'withFetchingStatus'
    >
  ) {}

  async resolveConfig(): Promise<DeepSeekResolvedConfig> {
    try {
      return {
        config: (await this.configResolver?.()) ?? { apiKey: '', source: null },
        error: null
      }
    } catch (error) {
      return { config: { apiKey: '', source: null }, error: errorMessage(error) }
    }
  }

  invalidateCredentialState(): void {
    this.host.providerUsageGate.clearSuspendedReading('deepseek')
    this.generation.invalidate()
    this.host.updateState({
      ...this.host.currentState(),
      deepseek: pendingOrDisabledSnapshot(this.host, 'deepseek')
    })
  }

  startFullCycle(signal: AbortSignal, options?: FullFetchOptions) {
    const beforeFetch = this.host.currentState().deepseek
    const providerSignal = this.host.providerUsageAbortSignal('deepseek')
    const cycle = new AbortController()
    const task = startDeepSeekUsageFetch({
      signal: AbortSignal.any([signal, providerSignal, cycle.signal]),
      enabled: this.host.isProviderUsageEnabled('deepseek'),
      rateLimitedUntilMs: !options?.force ? beforeFetch?.usageMetadata?.retryAtMs : undefined,
      previous: beforeFetch,
      resolveConfig: () => this.resolveConfig(),
      getGeneration: () => this.generation.current,
      getLastConfigHash: () => this.generation.lastConfigHash,
      onConfigChanged: (nextHash) => void this.generation.advance(nextHash),
      withFetchingStatus: (prev) => this.host.withFetchingStatus(prev, 'deepseek'),
      onBeforeFetch: (deepseek) => this.host.updateState({ ...this.host.currentState(), deepseek }),
      getCurrent: () => this.host.currentState().deepseek
    })
    return {
      promise: task.promise,
      abort: () => cycle.abort(),
      restoreIfAborted: task.restoreIfAborted,
      resolve: (fetched: Awaited<typeof task.promise>): ProviderRateLimits | null =>
        resolveDeepSeekCycleState({
          enabledNow: this.host.isProviderUsageEnabled('deepseek'),
          aborted: providerSignal.aborted,
          currentGeneration: this.generation.current,
          fetchGeneration: fetched.generation,
          configChanged: fetched.configChanged,
          skipped: fetched.skipped,
          settled: fetched.settled,
          beforeFetch,
          current: this.host.currentState().deepseek,
          applyStalePolicy: (fresh, prev) => this.host.applyStalePolicy(fresh, prev),
          onSettled: (reading) => this.host.trackActiveFailureStreak('deepseek', reading)
        })
    }
  }

  async runCycle(signal: AbortSignal, options?: { force?: boolean }): Promise<void> {
    if (signal.aborted || (!options?.force && !this.host.isProviderUsageEnabled('deepseek'))) {
      return
    }
    const providerSignal = this.host.providerUsageAbortSignal('deepseek')
    const fetchSignal = options?.force ? signal : AbortSignal.any([signal, providerSignal])
    const genAtStart = this.generation.current
    const resolved = await this.resolveConfig()
    const stillValid = () =>
      !signal.aborted &&
      (options?.force || (!providerSignal.aborted && this.host.isProviderUsageEnabled('deepseek')))
    if (!stillValid() || genAtStart !== this.generation.current) {
      return
    }
    const configChanged = this.generation.advance(hashDeepSeekConfig(resolved))
    const generation = this.generation.current
    const previous = this.host.currentState().deepseek
    this.host.updateState({
      ...this.host.currentState(),
      deepseek: this.host.withFetchingStatus(configChanged ? null : previous, 'deepseek')
    })
    const settled = await fetchDeepSeekFromConfig(resolved, fetchSignal)
    if (!stillValid() || generation !== this.generation.current) {
      return
    }
    const deepseek = settleSiblingProviderResult('deepseek', settled)
    this.host.trackActiveFailureStreak('deepseek', deepseek)
    this.host.updateState({
      ...this.host.currentState(),
      deepseek: configChanged ? deepseek : this.host.applyStalePolicy(deepseek, previous)
    })
  }
}
