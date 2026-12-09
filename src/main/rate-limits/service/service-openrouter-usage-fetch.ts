import { createHash } from 'node:crypto'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import {
  settleSiblingProviderFetch,
  settleSiblingProviderResult,
  type SettledProviderResult
} from './service-sibling-provider-result'
import type { OpenRouterResolvedConfig } from './service-types'

export function hashOpenRouterConfig(result: OpenRouterResolvedConfig): string {
  const { apiKey, source } = result.config
  return apiKey
    ? `${source ?? 'saved'}|${createHash('sha256').update(apiKey).digest('hex')}`
    : (result.error ?? '')
}

function makeOpenRouterCredentialError(message: string): ProviderRateLimits {
  return {
    provider: 'openrouter',
    session: null,
    weekly: null,
    monthly: null,
    prepaidBalance: null,
    extraUsage: null,
    updatedAt: Date.now(),
    error: message,
    status: 'error',
    usageMetadata: { failureKind: 'keychain-unavailable', source: 'web' }
  }
}

export function fetchOpenRouterFromConfig(
  resolved: OpenRouterResolvedConfig,
  signal: AbortSignal
): Promise<SettledProviderResult> {
  if (resolved.error) {
    return settleSiblingProviderFetch(
      Promise.resolve(makeOpenRouterCredentialError(resolved.error))
    )
  }
  return settleSiblingProviderFetch(
    import('../providers/openrouter/openrouter-fetcher').then(({ fetchOpenRouterUsage }) =>
      signal.aborted
        ? providerDisabledUsageSnapshot('openrouter')
        : fetchOpenRouterUsage(resolved.config.apiKey || null, resolved.config.source, signal)
    )
  )
}

export function startOpenRouterUsageFetch(options: {
  signal: AbortSignal
  enabled: boolean
  rateLimitedUntilMs?: number
  previous: ProviderRateLimits | null
  resolveConfig: () => Promise<OpenRouterResolvedConfig>
  getGeneration: () => number
  getLastConfigHash: () => string
  onConfigChanged: (nextHash: string) => void
  withFetchingStatus: (previous: ProviderRateLimits | null) => ProviderRateLimits
  onBeforeFetch: (beforeFetch: ProviderRateLimits | null) => void
  getCurrent: () => ProviderRateLimits | null
}): {
  promise: Promise<{
    settled: SettledProviderResult
    generation: number
    configChanged: boolean
    skipped: boolean
  }>
  restoreIfAborted: () => void
} {
  let publishedGen: number | null = null
  let publishedConfigChanged = false
  const restoreIfAborted = (): void => {
    if (
      publishedGen !== null &&
      publishedGen === options.getGeneration() &&
      options.getCurrent()?.status === 'fetching'
    ) {
      options.onBeforeFetch(publishedConfigChanged ? null : options.previous)
    }
  }
  if (!options.enabled) {
    const disabled = providerDisabledUsageSnapshot('openrouter')
    if (disabled !== options.previous) {
      options.onBeforeFetch(disabled)
    }
    return {
      promise: Promise.resolve({
        settled: { status: 'fulfilled', value: disabled },
        generation: options.getGeneration(),
        configChanged: false,
        skipped: true
      }),
      restoreIfAborted
    }
  }
  const genAtStart = options.getGeneration()
  const promise = options.resolveConfig().then(async (resolved) => {
    if (options.signal.aborted || genAtStart !== options.getGeneration()) {
      return {
        settled: {
          status: 'fulfilled' as const,
          value: providerDisabledUsageSnapshot('openrouter')
        },
        generation: genAtStart,
        configChanged: false,
        skipped: true
      }
    }
    const nextHash = hashOpenRouterConfig(resolved)
    const configChanged = nextHash !== options.getLastConfigHash()
    // Respect an active Retry-After hold only while credentials are unchanged; cross-process forget/rotation clears it.
    if (!configChanged && options.rateLimitedUntilMs && Date.now() < options.rateLimitedUntilMs) {
      return {
        settled: {
          status: 'fulfilled' as const,
          value: options.previous ?? providerDisabledUsageSnapshot('openrouter')
        },
        generation: genAtStart,
        configChanged: false,
        skipped: true
      }
    }
    if (configChanged) {
      options.onConfigChanged(nextHash)
    }
    const generation = options.getGeneration()
    const before = options.withFetchingStatus(configChanged ? null : options.previous)
    publishedGen = generation
    publishedConfigChanged = configChanged
    options.onBeforeFetch(before)
    const settled = await fetchOpenRouterFromConfig(resolved, options.signal)
    return { settled, generation, configChanged, skipped: false }
  })
  return { promise, restoreIfAborted }
}

export function resolveOpenRouterCycleState(options: {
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
    return providerDisabledUsageSnapshot('openrouter')
  }
  const shouldApply =
    !options.skipped && !options.aborted && options.fetchGeneration === options.currentGeneration
  if (!shouldApply) {
    return options.current
  }
  const reading = settleSiblingProviderResult('openrouter', options.settled)
  options.onSettled(reading)
  return options.configChanged ? reading : options.applyStalePolicy(reading, options.beforeFetch)
}
