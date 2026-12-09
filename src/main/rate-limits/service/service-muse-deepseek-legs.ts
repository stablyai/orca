import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { SettledProviderResult } from './service-sibling-provider-result'
import { resolveDeepSeekCycleState, resolveMuseCycleState } from './service-deepseek-usage-fetch'

/** Resolves the muse and deepseek settle legs; extracted so the full-cycle file stays in budget. */
export function resolveMuseAndDeepseekLegs(options: {
  museResultPromise: Promise<PromiseSettledResult<ProviderRateLimits>>
  museEnabled: boolean
  museProviderSignalAborted: boolean
  museBeforeFetch: ProviderRateLimits | null
  museCurrent: ProviderRateLimits | null
  deepseekProviderSignalAborted: boolean
  deepseekCurrentGeneration: number
  deepseekFetch: {
    generation: number
    configChanged: boolean
    skipped: boolean
    settled: SettledProviderResult
  }
  deepseekBeforeFetch: ProviderRateLimits | null
  deepseekCurrent: ProviderRateLimits | null
  isMuseEnabledNow: boolean
  isDeepseekEnabledNow: boolean
  hasDisabledMuseOverride: () => boolean
  applyStalePolicy: (
    fresh: ProviderRateLimits,
    prev: ProviderRateLimits | null
  ) => ProviderRateLimits
  trackActiveFailureStreak: (provider: 'muse' | 'deepseek', reading: ProviderRateLimits) => void
}): { muse: ProviderRateLimits | null; deepseek: ProviderRateLimits | null } {
  const muse = resolveMuseCycleState({
    museEnabledAtStart: options.museEnabled,
    museEnabledNow: options.isMuseEnabledNow,
    aborted: options.museProviderSignalAborted,
    settled: options.museResultPromise,
    beforeFetch: options.museBeforeFetch,
    current: options.museCurrent,
    hasDisabledMuseOverride: options.hasDisabledMuseOverride,
    applyStalePolicy: options.applyStalePolicy,
    onSettled: (reading) => options.trackActiveFailureStreak('muse', reading)
  })
  const deepseek = resolveDeepSeekCycleState({
    enabledNow: options.isDeepseekEnabledNow,
    aborted: options.deepseekProviderSignalAborted,
    currentGeneration: options.deepseekCurrentGeneration,
    fetchGeneration: options.deepseekFetch.generation,
    configChanged: options.deepseekFetch.configChanged,
    skipped: options.deepseekFetch.skipped,
    settled: options.deepseekFetch.settled,
    beforeFetch: options.deepseekBeforeFetch,
    current: options.deepseekCurrent,
    applyStalePolicy: options.applyStalePolicy,
    onSettled: (reading) => options.trackActiveFailureStreak('deepseek', reading)
  })
  return { muse, deepseek }
}
