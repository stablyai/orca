import { mergeGrokBuildUsage } from '../../../../../shared/agent-usage/display/grok-cursor-usage-dedupe'
import {
  CURSOR_MODELS_BUCKET_NAME,
  CURSOR_OTHER_MODELS_BUCKET_NAME,
  CURSOR_ON_DEMAND_BUCKET_NAME
} from '../../../../../shared/agent-usage/rate-limits/cursor-usage-buckets'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'

const NOW = Date.now()

export function fixtureWindow(
  usedPercent: number,
  windowMinutes: number,
  resetsInMs: number
): RateLimitWindow {
  return {
    usedPercent,
    windowMinutes,
    resetsAt: NOW + resetsInMs + 5_000,
    resetDescription: null
  }
}

export function fixtureProvider(provider: ProviderRateLimits['provider']): ProviderRateLimits {
  return {
    provider,
    session: null,
    weekly: null,
    updatedAt: NOW - 30_000,
    error: null,
    status: 'ok'
  }
}

export function grokBuildReadings(sharedGrokPlan: boolean): ProviderRateLimits[] {
  const week = (percent: number) => fixtureWindow(percent, 10_080, 4 * 24 * 60 * 60_000)
  const providers: ProviderRateLimits[] = [
    {
      ...fixtureProvider('grok'),
      weekly: week(64),
      usageMetadata: { source: 'oauth', isUnifiedBillingUser: true }
    },
    {
      ...fixtureProvider('cursor'),
      planType: 'super',
      monthly: week(78),
      buckets: [
        { ...week(64.56), name: CURSOR_MODELS_BUCKET_NAME },
        { ...week(13), name: CURSOR_OTHER_MODELS_BUCKET_NAME },
        { ...week(5), name: CURSOR_ON_DEMAND_BUCKET_NAME }
      ],
      usageMetadata: { source: 'cli', sharedGrokPlan }
    }
  ]
  return mergeGrokBuildUsage(providers)
}
