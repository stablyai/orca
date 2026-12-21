import { createHash } from 'node:crypto'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import {
  settleSiblingProviderFetch,
  settleSiblingProviderResult,
  type SettledProviderResult
} from './service-sibling-provider-result'
import type { XiaomiMimoRateLimitConfig, XiaomiMimoResolvedConfig } from './service-types'

export async function resolveXiaomiMimoConfigFromResolver(
  resolver:
    | (() => XiaomiMimoRateLimitConfig | Promise<XiaomiMimoRateLimitConfig>)
    | null
    | undefined,
  toErrorMessage: (error: unknown) => string
): Promise<XiaomiMimoResolvedConfig> {
  try {
    return {
      config: (await resolver?.()) ?? { sessionCookie: '' },
      error: null
    }
  } catch (error) {
    return { config: { sessionCookie: '' }, error: toErrorMessage(error) }
  }
}

/** Hash the saved cookie so a rotated cookie invalidates the cached reading without exposing it. */
export function hashXiaomiMimoConfig(result: XiaomiMimoResolvedConfig): string {
  const cookie = result.config.sessionCookie
  return cookie ? createHash('sha256').update(cookie).digest('hex') : (result.error ?? '')
}

function makeXiaomiMimoCredentialError(message: string): ProviderRateLimits {
  return {
    provider: 'xiaomi-mimo',
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error: message,
    status: 'error',
    usageMetadata: { failureKind: 'missing-credentials', source: 'web' }
  }
}

export function fetchXiaomiMimoFromConfig(
  resolved: XiaomiMimoResolvedConfig,
  signal: AbortSignal
): Promise<SettledProviderResult> {
  if (resolved.error) {
    return settleSiblingProviderFetch(
      Promise.resolve(makeXiaomiMimoCredentialError(resolved.error))
    )
  }
  return settleSiblingProviderFetch(
    import('../providers/xiaomi-mimo/xiaomi-mimo-fetcher').then(({ fetchXiaomiMimoRateLimits }) =>
      signal.aborted
        ? providerDisabledUsageSnapshot('xiaomi-mimo')
        : fetchXiaomiMimoRateLimits({ cookie: resolved.config.sessionCookie, signal })
    )
  )
}

export function startXiaomiMimoUsageFetch(options: {
  signal: AbortSignal
  enabled: boolean
  rateLimitedUntilMs?: number
  previous: ProviderRateLimits | null
  resolveConfig: () => Promise<XiaomiMimoResolvedConfig>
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
  const restoreIfAborted = (): void => {
    if (
      publishedGen !== null &&
      publishedGen === options.getGeneration() &&
      options.getCurrent()?.status === 'fetching'
    ) {
      options.onBeforeFetch(options.previous)
    }
  }
  if (!options.enabled) {
    const disabled = providerDisabledUsageSnapshot('xiaomi-mimo')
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
          value: providerDisabledUsageSnapshot('xiaomi-mimo')
        },
        generation: genAtStart,
        configChanged: false,
        skipped: true
      }
    }
    const nextHash = hashXiaomiMimoConfig(resolved)
    const configChanged = nextHash !== options.getLastConfigHash()
    // Respect an active Retry-After hold only while credentials are unchanged; cross-process forget/rotation clears it.
    if (!configChanged && options.rateLimitedUntilMs && Date.now() < options.rateLimitedUntilMs) {
      return {
        settled: {
          status: 'fulfilled' as const,
          value: options.previous ?? providerDisabledUsageSnapshot('xiaomi-mimo')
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
    options.onBeforeFetch(before)
    const settled = await fetchXiaomiMimoFromConfig(resolved, options.signal)
    return { settled, generation, configChanged, skipped: false }
  })
  return { promise, restoreIfAborted }
}

export function resolveXiaomiMimoCycleState(options: {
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
    return providerDisabledUsageSnapshot('xiaomi-mimo')
  }
  const shouldApply =
    !options.skipped && !options.aborted && options.fetchGeneration === options.currentGeneration
  if (!shouldApply) {
    return options.current
  }
  const reading = settleSiblingProviderResult('xiaomi-mimo', options.settled)
  options.onSettled(reading)
  return options.configChanged ? reading : options.applyStalePolicy(reading, options.beforeFetch)
}
