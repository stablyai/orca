import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import { applyStalePolicy, withoutResetWindows } from './service-result-policy'
import {
  settleSiblingProviderResult,
  type SettledProviderResult
} from './service-sibling-provider-result'

export function resolveMistralVibeCycleState(options: {
  enabledNow: boolean
  aborted: boolean
  settled: SettledProviderResult | null
  beforeFetch: ProviderRateLimits | null
  current: ProviderRateLimits | null
  onSettled: (reading: ProviderRateLimits) => void
}): ProviderRateLimits | null {
  const { settled, beforeFetch } = options
  if (!options.enabledNow) {
    return providerDisabledUsageSnapshot('mistral-vibe')
  }
  if (options.aborted) {
    return options.current
  }
  if (!settled) {
    // A Retry-After hold can outlast the monthly window.
    return beforeFetch && withoutResetWindows(beforeFetch, Date.now())
  }
  const fresh = settleSiblingProviderResult('mistral-vibe', settled)
  options.onSettled(fresh)
  return applyStalePolicy(fresh, beforeFetch)
}
