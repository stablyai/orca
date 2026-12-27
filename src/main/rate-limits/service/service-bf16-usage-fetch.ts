import { createHash } from 'node:crypto'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import {
  settleSiblingProviderFetch,
  settleSiblingProviderResult,
  type SettledProviderResult
} from './service-sibling-provider-result'
import type { Bf16ResolvedConfig } from './service-types'

export function hashBf16Config(result: Bf16ResolvedConfig): string {
  const { apiKey, source } = result.config
  return apiKey
    ? `${source ?? 'saved'}|${createHash('sha256').update(apiKey).digest('hex')}`
    : (result.error ?? '')
}

function makeBf16CredentialError(message: string): ProviderRateLimits {
  return {
    provider: 'bf16',
    session: null,
    weekly: null,
    monthly: null,
    prepaidBalance: null,
    updatedAt: Date.now(),
    error: message,
    status: 'error',
    usageMetadata: {
      failureKind: 'keychain-unavailable',
      source: 'web',
      authProvenance: 'unverified'
    }
  }
}

export function fetchBf16FromConfig(
  resolved: Bf16ResolvedConfig,
  signal: AbortSignal
): Promise<SettledProviderResult> {
  if (resolved.error) {
    return settleSiblingProviderFetch(Promise.resolve(makeBf16CredentialError(resolved.error)))
  }
  return settleSiblingProviderFetch(
    import('../providers/bf16/bf16-fetcher').then(({ fetchBf16Usage }) =>
      signal.aborted
        ? providerDisabledUsageSnapshot('bf16')
        : fetchBf16Usage(resolved.config.apiKey || null, resolved.config.source, signal)
    )
  )
}

export function bf16ReadingAfterAbort(
  previous: ProviderRateLimits | null,
  configChanged: boolean
): ProviderRateLimits | null {
  return configChanged || previous?.status === 'fetching' ? null : previous
}

export function startBf16UsageFetch(options: {
  signal: AbortSignal
  enabled: boolean
  rateLimitedUntilMs?: number
  previous: ProviderRateLimits | null
  resolveConfig: () => Promise<Bf16ResolvedConfig>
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
      options.onBeforeFetch(bf16ReadingAfterAbort(options.previous, publishedConfigChanged))
    }
  }
  // Disabled at cycle start: preserve an explicit manual reading rather than overwriting it.
  if (!options.enabled) {
    const disabled = providerDisabledUsageSnapshot('bf16')
    if (options.previous === null) {
      options.onBeforeFetch(disabled)
    }
    return {
      promise: Promise.resolve({
        settled: { status: 'fulfilled', value: options.previous ?? disabled },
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
          value: providerDisabledUsageSnapshot('bf16')
        },
        generation: genAtStart,
        configChanged: false,
        skipped: true
      }
    }
    const nextHash = hashBf16Config(resolved)
    const configChanged = nextHash !== options.getLastConfigHash()
    // Respect an active Retry-After hold only while credentials are unchanged; rotation clears it.
    if (!configChanged && options.rateLimitedUntilMs && Date.now() < options.rateLimitedUntilMs) {
      return {
        settled: {
          status: 'fulfilled' as const,
          value: options.previous ?? providerDisabledUsageSnapshot('bf16')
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
    const settled = await fetchBf16FromConfig(resolved, options.signal)
    return { settled, generation, configChanged, skipped: false }
  })
  return { promise, restoreIfAborted }
}

export function resolveBf16CycleState(options: {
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
    return options.skipped ? options.current : providerDisabledUsageSnapshot('bf16')
  }
  const shouldApply =
    !options.skipped && !options.aborted && options.fetchGeneration === options.currentGeneration
  if (!shouldApply) {
    return options.current
  }
  const reading = settleSiblingProviderResult('bf16', options.settled)
  options.onSettled(reading)
  return options.configChanged ? reading : options.applyStalePolicy(reading, options.beforeFetch)
}
