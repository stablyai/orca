import type { RateLimitState } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { createRateLimitServiceParts } from './rate-limit-service-parts'

type Parts = ReturnType<typeof createRateLimitServiceParts>

export async function refreshAndRead(
  parts: Parts,
  fetch: Promise<void>,
  waitForZcode = false
): Promise<RateLimitState> {
  await fetch
  if (waitForZcode) {
    await parts.zcodeAdditionalPlans.waitForIdle()
  }
  return parts.getState()
}

export function refreshAntigravityForParts(
  parts: Parts,
  options?: { allowDisabled?: boolean }
): Promise<RateLimitState> {
  return parts.antigravity.lane
    .fetch({ force: true, allowDisabled: options?.allowDisabled ?? true })
    .then(() => parts.getState())
}
