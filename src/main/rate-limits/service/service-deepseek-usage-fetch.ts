import { createHash } from 'node:crypto'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import {
  settleSiblingProviderFetch,
  settleSiblingProviderResult,
  type SettledProviderResult
} from './service-sibling-provider-result'
import type { DeepSeekResolvedConfig } from './service-types'

export function hashDeepSeekConfig(result: DeepSeekResolvedConfig): string {
  const { apiKey, source } = result.config
  return apiKey
    ? `${source ?? 'saved'}|${createHash('sha256').update(apiKey).digest('hex')}`
    : (result.error ?? '')
}

function makeDeepSeekCredentialError(message: string): ProviderRateLimits {
  return {
    provider: 'deepseek',
    session: null,
    weekly: null,
    monthly: null,
    prepaidBalance: null,
    updatedAt: Date.now(),
    error: message,
    status: 'error',
    usageMetadata: { failureKind: 'keychain-unavailable', source: 'web' }
  }
}

export function fetchDeepSeekFromConfig(
  resolved: DeepSeekResolvedConfig,
  signal: AbortSignal
): Promise<SettledProviderResult> {
  if (resolved.error) {
    return settleSiblingProviderFetch(Promise.resolve(makeDeepSeekCredentialError(resolved.error)))
  }
  return settleSiblingProviderFetch(
    import('../providers/deepseek/deepseek-fetcher').then(({ fetchDeepSeekUsage }) =>
      signal.aborted
        ? providerDisabledUsageSnapshot('deepseek')
        : fetchDeepSeekUsage(resolved.config.apiKey || null, resolved.config.source, signal)
    )
  )
}

export function startDeepSeekUsageFetch(options: {
  signal: AbortSignal
  enabled: boolean
  previous: ProviderRateLimits | null
  resolveConfig: () => Promise<DeepSeekResolvedConfig>
  getGeneration: () => number
  getLastConfigHash: () => string
  onConfigChanged: (nextHash: string) => void
  withFetchingStatus: (previous: ProviderRateLimits | null) => ProviderRateLimits
  onBeforeFetch: (beforeFetch: ProviderRateLimits) => void
}): Promise<{
  settled: SettledProviderResult
  generation: number
  configChanged: boolean
  skipped: boolean
}> {
  if (!options.enabled) {
    const disabled = providerDisabledUsageSnapshot('deepseek')
    if (disabled !== options.previous) {
      options.onBeforeFetch(disabled)
    }
    return Promise.resolve({
      settled: { status: 'fulfilled', value: disabled },
      generation: options.getGeneration(),
      configChanged: false,
      skipped: true
    })
  }
  const genAtStart = options.getGeneration()
  return options.resolveConfig().then(async (resolved) => {
    if (options.signal.aborted || genAtStart !== options.getGeneration()) {
      return {
        settled: { status: 'fulfilled', value: providerDisabledUsageSnapshot('deepseek') },
        generation: genAtStart,
        configChanged: false,
        skipped: true
      }
    }
    const nextHash = hashDeepSeekConfig(resolved)
    const configChanged = nextHash !== options.getLastConfigHash()
    if (configChanged) {
      options.onConfigChanged(nextHash)
    }
    const generation = options.getGeneration()
    const before = options.withFetchingStatus(configChanged ? null : options.previous)
    options.onBeforeFetch(before)
    const settled = await fetchDeepSeekFromConfig(resolved, options.signal)
    return { settled, generation, configChanged, skipped: false }
  })
}

export function resolveDeepSeekCycleState(options: {
  enabledNow: boolean
  aborted: boolean
  currentGeneration: number
  fetchGeneration: number
  configChanged: boolean
  skipped: boolean
  settled: SettledProviderResult
  beforeFetch: ProviderRateLimits | null
  current: ProviderRateLimits | null
  applyStalePolicy: (
    fresh: ProviderRateLimits,
    previous: ProviderRateLimits | null
  ) => ProviderRateLimits
  onSettled: (reading: ProviderRateLimits) => void
}): ProviderRateLimits | null {
  if (!options.enabledNow) {
    return providerDisabledUsageSnapshot('deepseek')
  }
  const shouldApply =
    !options.skipped && !options.aborted && options.fetchGeneration === options.currentGeneration
  if (!shouldApply) {
    return options.current
  }
  const reading = settleSiblingProviderResult('deepseek', options.settled)
  options.onSettled(reading)
  return options.configChanged ? reading : options.applyStalePolicy(reading, options.beforeFetch)
}
