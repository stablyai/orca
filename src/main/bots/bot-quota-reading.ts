import { DEFAULT_BOT_QUOTA_PAUSE_PERCENT } from '../../shared/bot-types'
import type { ProviderRateLimits } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { STALE_THRESHOLD_MS } from '../rate-limits/service/service-types'

export function botQuotaBelowThreshold(
  reading: ProviderRateLimits,
  model: string | undefined
): boolean {
  const now = Date.now()
  const age = now - reading.updatedAt
  if (reading.status !== 'ok' || !(age >= 0 && age <= STALE_THRESHOLD_MS)) {
    return false
  }
  const fable = reading.provider === 'claude' && /^(?:claude-)?fable(?:-|$)/i.test(model ?? '')
  return [
    reading.session,
    reading.weekly,
    reading.monthly,
    fable ? reading.fableWeekly : null
  ].some(
    (window) =>
      window &&
      window.usedPercent > 100 - DEFAULT_BOT_QUOTA_PAUSE_PERCENT &&
      window.usedPercent <= 100 &&
      (window.resetsAt === null || window.resetsAt > now)
  )
}
