import { DEFAULT_BOT_QUOTA_PAUSE_PERCENT } from '../../shared/bot-types'
import type { ProviderRateLimits } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { STALE_THRESHOLD_MS } from '../rate-limits/service/service-types'

const windows = ['session', 'weekly', 'monthly', 'fableWeekly'] as const
export type QuotaWindow = (typeof windows)[number]

export function lowBotQuotaWindows(
  reading: ProviderRateLimits,
  model: string | undefined,
  previous: QuotaWindow[] = [],
  percent = DEFAULT_BOT_QUOTA_PAUSE_PERCENT
): QuotaWindow[] | undefined {
  const now = Date.now()
  const age = now - reading.updatedAt
  if (reading.status !== 'ok' || !(age >= 0 && age <= STALE_THRESHOLD_MS)) {
    return undefined
  }
  const low: QuotaWindow[] = []
  const known: QuotaWindow[] = []
  const fable = reading.provider === 'claude' && /^(?:claude-)?fable(?:-|$)/i.test(model ?? '')
  for (const key of windows) {
    if (key === 'fableWeekly' && !fable) {
      continue
    }
    const window = reading[key]
    if (
      !window ||
      !(window.usedPercent >= 0 && window.usedPercent <= 100) ||
      !(window.resetsAt === null || window.resetsAt > now)
    ) {
      continue
    }
    known.push(key)
    if (window.usedPercent > 100 - percent) {
      low.push(key)
    }
  }
  return low.length ||
    (known.length &&
      previous.every((key) => known.includes(key) || (key === 'fableWeekly' && !fable)))
    ? low
    : undefined
}
