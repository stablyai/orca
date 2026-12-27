import { errorMessage } from '#shared/errors/error-message'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  bf16ReadingAfterAbort,
  fetchBf16FromConfig,
  hashBf16Config,
  resolveBf16CycleState,
  startBf16UsageFetch
} from '../service-bf16-usage-fetch'
import { settleSiblingProviderResult } from '../service-sibling-provider-result'
import type { Bf16ConfigResolver, Bf16ResolvedConfig, FullFetchOptions } from '../service-types'
import { pendingOrDisabledSnapshot, type SiblingProviderHost } from './sibling-provider-host'
import { UsageConfigGeneration } from './usage-config-generation'

export class Bf16Usage {
  configResolver: Bf16ConfigResolver | null = null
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

  async resolveConfig(): Promise<Bf16ResolvedConfig> {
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
    this.host.providerUsageGate.clearSuspendedReading('bf16')
    this.generation.invalidate()
    this.host.updateState({
      ...this.host.currentState(),
      bf16: pendingOrDisabledSnapshot(this.host, 'bf16')
    })
  }

  startFullCycle(signal: AbortSignal, options?: FullFetchOptions) {
    const beforeFetch = this.host.currentState().bf16
    const providerSignal = this.host.providerUsageAbortSignal('bf16')
    const cycle = new AbortController()
    const task = startBf16UsageFetch({
      signal: AbortSignal.any([signal, providerSignal, cycle.signal]),
      enabled: this.host.isProviderUsageEnabled('bf16'),
      rateLimitedUntilMs: !options?.force ? beforeFetch?.usageMetadata?.retryAtMs : undefined,
      previous: beforeFetch,
      resolveConfig: () => this.resolveConfig(),
      getGeneration: () => this.generation.current,
      getLastConfigHash: () => this.generation.lastConfigHash,
      onConfigChanged: (nextHash) => void this.generation.advance(nextHash),
      withFetchingStatus: (prev) => this.host.withFetchingStatus(prev, 'bf16'),
      onBeforeFetch: (bf16) => this.host.updateState({ ...this.host.currentState(), bf16 }),
      getCurrent: () => this.host.currentState().bf16
    })
    return {
      promise: task.promise,
      abort: () => cycle.abort(),
      restoreIfAborted: task.restoreIfAborted,
      resolve: (fetched: Awaited<typeof task.promise>): ProviderRateLimits | null =>
        resolveBf16CycleState({
          enabledNow: this.host.isProviderUsageEnabled('bf16'),
          aborted: providerSignal.aborted,
          currentGeneration: this.generation.current,
          fetchGeneration: fetched.generation,
          configChanged: fetched.configChanged,
          skipped: fetched.skipped,
          settled: fetched.settled,
          beforeFetch,
          current: this.host.currentState().bf16,
          applyStalePolicy: (fresh, prev) => this.host.applyStalePolicy(fresh, prev),
          onSettled: (reading) => this.host.trackActiveFailureStreak('bf16', reading)
        })
    }
  }

  async runCycle(signal: AbortSignal, options?: { force?: boolean }): Promise<void> {
    if (signal.aborted || (!options?.force && !this.host.isProviderUsageEnabled('bf16'))) {
      return
    }
    const providerSignal = this.host.providerUsageAbortSignal('bf16')
    const fetchSignal = options?.force ? signal : AbortSignal.any([signal, providerSignal])
    const genAtStart = this.generation.current
    const resolved = await this.resolveConfig()
    const stillValid = () =>
      !signal.aborted &&
      (options?.force || (!providerSignal.aborted && this.host.isProviderUsageEnabled('bf16')))
    if (!stillValid() || genAtStart !== this.generation.current) {
      return
    }
    const configChanged = this.generation.advance(hashBf16Config(resolved))
    const generation = this.generation.current
    const previous = this.host.currentState().bf16
    this.host.updateState({
      ...this.host.currentState(),
      bf16: this.host.withFetchingStatus(configChanged ? null : previous, 'bf16')
    })
    const settled = await fetchBf16FromConfig(resolved, fetchSignal)
    if (!stillValid() || generation !== this.generation.current) {
      if (
        generation === this.generation.current &&
        this.host.currentState().bf16?.status === 'fetching'
      ) {
        this.host.updateState({
          ...this.host.currentState(),
          bf16: bf16ReadingAfterAbort(previous, configChanged)
        })
      }
      return
    }
    const bf16 = settleSiblingProviderResult('bf16', settled)
    this.host.trackActiveFailureStreak('bf16', bf16)
    this.host.updateState({
      ...this.host.currentState(),
      bf16: configChanged ? bf16 : this.host.applyStalePolicy(bf16, previous)
    })
  }
}
