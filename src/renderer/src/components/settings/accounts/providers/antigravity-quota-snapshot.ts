import type { Translate } from '@/i18n/use-translate'
import { WEEKLY_WINDOW_MINUTES } from '../../../../../../shared/agent-usage/display/usage-provider-windows'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { validResetAt } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-reset-format'
import { getWindowSections } from '../../../status-bar/usage/provider-usage-labels'

export const SESSION_WINDOW_MINUTES = 300

export type AntigravityQuotaPeriod = '5h' | 'weekly' | 'other'

export type AntigravityQuotaWindow = {
  key: string
  label: string
  period: AntigravityQuotaPeriod
  window: RateLimitWindow
}

export type AntigravityQuotaResetStatus = 'pending' | 'passed' | 'unknown'

function periodOf(windowMinutes: number): AntigravityQuotaPeriod {
  if (windowMinutes === SESSION_WINDOW_MINUTES) {
    return '5h'
  }
  return windowMinutes === WEEKLY_WINDOW_MINUTES ? 'weekly' : 'other'
}

/** Every cached window in the snapshot, labeled like the usage panel; session/weekly when agy sent no buckets. */
export function antigravityQuotaWindows(
  limits: ProviderRateLimits | null,
  t: Translate
): AntigravityQuotaWindow[] {
  if (!limits) {
    return []
  }
  return getWindowSections(limits, t).flatMap((section, index) =>
    section.window && Number.isFinite(section.window.usedPercent)
      ? [
          {
            key: `${index}:${section.label}`,
            label: section.label,
            period: periodOf(section.window.windowMinutes),
            window: section.window
          }
        ]
      : []
  )
}

export function antigravityQuotaResetStatus(
  window: RateLimitWindow,
  now: number
): AntigravityQuotaResetStatus {
  const reset = validResetAt(window.resetsAt)
  if (reset === null) {
    return 'unknown'
  }
  return reset > now ? 'pending' : 'passed'
}

/** A used window whose reset has passed means the cached percentages can no longer be trusted. */
export function antigravityQuotaResetPassed(
  windows: readonly AntigravityQuotaWindow[],
  now: number
): boolean {
  return windows.some(
    ({ window }) => window.usedPercent > 0 && antigravityQuotaResetStatus(window, now) === 'passed'
  )
}

/** Tightest window of each period, for the compact inline line; the popover shows every window. */
export function antigravityQuotaHighlights(
  windows: readonly AntigravityQuotaWindow[]
): AntigravityQuotaWindow[] {
  const picked = (['5h', 'weekly'] as const).flatMap((period) => {
    const candidates = windows.filter((entry) => entry.period === period)
    return candidates.length > 0
      ? [
          candidates.reduce((tightest, entry) =>
            entry.window.usedPercent > tightest.window.usedPercent ? entry : tightest
          )
        ]
      : []
  })
  return picked.length > 0 ? picked : windows.slice(0, 2)
}
