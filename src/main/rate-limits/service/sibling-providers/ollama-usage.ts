import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { providerDisabledUsageSnapshot } from '../disabled-usage-snapshot'
import { prepareOllamaResultPromise } from '../../providers/ollama/ollama-usage-cycle-preparation'
import {
  settleSiblingProviderResult,
  type SettledProviderResult
} from '../service-sibling-provider-result'
import { pendingOrDisabledSnapshot, type SiblingProviderHost } from './sibling-provider-host'
import { UsageConfigGeneration } from './usage-config-generation'

export class OllamaUsage {
  readonly generation = new UsageConfigGeneration()

  constructor(
    private readonly host: Pick<
      SiblingProviderHost,
      | 'applyStalePolicy'
      | 'currentState'
      | 'isProviderUsageEnabled'
      | 'networkProxySettings'
      | 'providerUsageAbortSignal'
      | 'providerUsageGate'
      | 'trackActiveFailureStreak'
      | 'updateState'
      | 'withFetchingStatus'
    >
  ) {}

  fetch(signal: AbortSignal): Promise<SettledProviderResult> {
    return prepareOllamaResultPromise(signal, this.host.networkProxySettings())
  }

  prepareFullCycleFetch(
    disabled: boolean,
    signal: AbortSignal,
    providerSignal: AbortSignal
  ): { ollamaGeneration: number; ollamaResultPromise: Promise<SettledProviderResult> } {
    return {
      ollamaGeneration: this.generation.current,
      ollamaResultPromise: disabled
        ? Promise.resolve({
            status: 'fulfilled' as const,
            value: providerDisabledUsageSnapshot('ollama')
          })
        : this.fetch(AbortSignal.any([signal, providerSignal]))
    }
  }

  invalidateCredentialState(): void {
    this.host.providerUsageGate.clearSuspendedReading('ollama')
    this.generation.invalidate()
    this.host.updateState({
      ...this.host.currentState(),
      ollama: pendingOrDisabledSnapshot(this.host, 'ollama')
    })
  }

  async runCycle(signal: AbortSignal, options?: { force?: boolean }): Promise<void> {
    if (signal.aborted || (!options?.force && !this.host.isProviderUsageEnabled('ollama'))) {
      return
    }
    const providerSignal = this.host.providerUsageAbortSignal('ollama')
    const fetchSignal = options?.force ? signal : AbortSignal.any([signal, providerSignal])
    const generation = this.generation.current
    const previous = this.host.currentState().ollama
    this.host.updateState({
      ...this.host.currentState(),
      ollama: this.host.withFetchingStatus(previous, 'ollama')
    })

    let settled: SettledProviderResult
    try {
      settled = await this.fetch(fetchSignal)
    } catch (reason) {
      settled = { status: 'rejected', reason }
    }
    if (
      signal.aborted ||
      generation !== this.generation.current ||
      (!options?.force && (providerSignal.aborted || !this.host.isProviderUsageEnabled('ollama')))
    ) {
      return
    }
    const ollama: ProviderRateLimits = settleSiblingProviderResult('ollama', settled)
    this.host.trackActiveFailureStreak('ollama', ollama)
    this.host.updateState({
      ...this.host.currentState(),
      ollama: this.host.applyStalePolicy(ollama, previous)
    })
  }
}
