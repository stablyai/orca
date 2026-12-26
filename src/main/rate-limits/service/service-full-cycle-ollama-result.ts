import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { FetchAllCyclePrepared } from './full-cycle-prepared'
import { applyStalePolicy } from './service-result-policy'
import {
  settleSiblingProviderResult,
  type SettledProviderResult
} from './service-sibling-provider-result'
import type { GatedUsageProvider } from './service-types'
import type { FullCycleDeps } from './service-full-cycle-preparation'

export function resolveOllamaFullCycleResult(
  prepared: Pick<FetchAllCyclePrepared, 'ollamaGeneration' | 'previousState'>,
  settled: SettledProviderResult,
  deps: Pick<FullCycleDeps, 'siblings' | 'readings' | 'backoff'>,
  isCurrent: (provider: GatedUsageProvider) => boolean
): ProviderRateLimits | null {
  if (
    !isCurrent('ollama') ||
    prepared.ollamaGeneration !== deps.siblings.ollama.generation.current
  ) {
    return deps.readings.current.ollama
  }
  const reading = settleSiblingProviderResult('ollama', settled)
  deps.backoff.track('ollama', reading)
  return applyStalePolicy(reading, prepared.previousState.ollama)
}
