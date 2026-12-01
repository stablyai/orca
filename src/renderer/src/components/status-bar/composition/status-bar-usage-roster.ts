import type {
  ProviderRateLimits,
  RateLimitState
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { useResetCountdownClock } from '../usage/useResetCountdownClock'
import {
  mergeGrokBuildUsage,
  sharedGrokWeekResetAt
} from '../../../../../shared/agent-usage/display/grok-cursor-usage-dedupe'
import { isOwnerNotSetUpPlaceholder } from '../usage/owner-usage-rate-limits'

export function useGrokBuildResetClock(limits: RateLimitState): number {
  return useResetCountdownClock([
    limits.cursor?.usageMetadata?.sharedGrokPlan
      ? sharedGrokWeekResetAt(limits.grok?.weekly, limits.cursor.buckets)
      : null
  ])
}

export function getUsageRoster(
  visible: (ProviderRateLimits | null)[],
  now: number
): ProviderRateLimits[] {
  // The usage row clips from the end, so placeholders give way first.
  return mergeGrokBuildUsage(
    visible.filter((p) => p !== null),
    now
  ).sort((a, b) => Number(isOwnerNotSetUpPlaceholder(a)) - Number(isOwnerNotSetUpPlaceholder(b)))
}
