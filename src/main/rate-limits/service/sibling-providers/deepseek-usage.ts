import { fetchDeepSeekFromConfig, hashDeepSeekConfig } from '../service-deepseek-usage-fetch'
import { settleSiblingProviderResult } from '../service-sibling-provider-result'
import type { DeepSeekRateLimitConfig, DeepSeekResolvedConfig } from '../service-types'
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
