import { fetchDeepSeekFromConfig, hashDeepSeekConfig } from './service-deepseek-usage-fetch'
import { fetchOpenRouterFromConfig, hashOpenRouterConfig } from './service-openrouter-usage-fetch'
import { settleSiblingProviderResult } from './service-sibling-provider-result'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type {
  ActiveRateLimitProvider,
  DeepSeekResolvedConfig,
  OpenRouterResolvedConfig
} from './service-types'

export type PrepaidProviderCycleHost<TConfig> = {
  isProviderUsageEnabled: (provider: 'deepseek' | 'openrouter') => boolean
  providerUsageAbortSignal: (provider: 'deepseek' | 'openrouter') => AbortSignal
  resolveConfig: () => Promise<TConfig>
  getGeneration: () => number
  bumpGeneration: () => number
  getLastConfigHash: () => string
  setLastConfigHash: (hash: string) => void
  getPrevious: () => ProviderRateLimits | null
  withFetchingStatus: (previous: ProviderRateLimits | null) => ProviderRateLimits
  publishReading: (reading: ProviderRateLimits) => void
  trackActiveFailureStreak: (provider: ActiveRateLimitProvider, reading: ProviderRateLimits) => void
  applyStalePolicy: (
    fresh: ProviderRateLimits,
    previous: ProviderRateLimits | null
  ) => ProviderRateLimits
}

async function runPrepaidOnlyCycle<TConfig>(
  provider: 'deepseek' | 'openrouter',
  host: PrepaidProviderCycleHost<TConfig>,
  hashConfig: (config: TConfig) => string,
  fetchFromConfig: (
    config: TConfig,
    signal: AbortSignal
  ) => Promise<PromiseSettledResult<ProviderRateLimits>>,
  signal: AbortSignal,
  options?: { force?: boolean }
): Promise<void> {
  if (signal.aborted || (!options?.force && !host.isProviderUsageEnabled(provider))) {
    return
  }
  const providerSignal = host.providerUsageAbortSignal(provider)
  const fetchSignal = options?.force ? signal : AbortSignal.any([signal, providerSignal])
  const genAtStart = host.getGeneration()
  const resolved = await host.resolveConfig()
  const stillValid = () =>
    !signal.aborted &&
    (options?.force || (!providerSignal.aborted && host.isProviderUsageEnabled(provider)))
  if (!stillValid() || genAtStart !== host.getGeneration()) {
    return
  }
  const nextHash = hashConfig(resolved)
  const configChanged = nextHash !== host.getLastConfigHash()
  if (configChanged) {
    host.setLastConfigHash(nextHash)
    host.bumpGeneration()
  }
  const generation = host.getGeneration()
  const previous = host.getPrevious()
  host.publishReading(host.withFetchingStatus(configChanged ? null : previous))
  const settled = await fetchFromConfig(resolved, fetchSignal)
  if (!stillValid() || generation !== host.getGeneration()) {
    return
  }
  const reading = settleSiblingProviderResult(provider, settled)
  host.trackActiveFailureStreak(provider, reading)
  host.publishReading(configChanged ? reading : host.applyStalePolicy(reading, previous))
}

export function runDeepSeekOnlyUsageCycle(
  host: PrepaidProviderCycleHost<DeepSeekResolvedConfig>,
  signal: AbortSignal,
  options?: { force?: boolean }
): Promise<void> {
  return runPrepaidOnlyCycle(
    'deepseek',
    host,
    hashDeepSeekConfig,
    fetchDeepSeekFromConfig,
    signal,
    options
  )
}

export function runOpenRouterOnlyUsageCycle(
  host: PrepaidProviderCycleHost<OpenRouterResolvedConfig>,
  signal: AbortSignal,
  options?: { force?: boolean }
): Promise<void> {
  return runPrepaidOnlyCycle(
    'openrouter',
    host,
    hashOpenRouterConfig,
    fetchOpenRouterFromConfig,
    signal,
    options
  )
}
