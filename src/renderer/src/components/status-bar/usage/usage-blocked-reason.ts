import type { Translate } from '@/i18n/use-translate'
import type { RateLimitWindow } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { validResetAt } from '../../../../../shared/agent-usage/rate-limits/rate-limit-reset-format'
import { formatCompactResetDuration } from './rate-limit-window-localized-label'

/** Hover reason for a blocked window, naming the spent window by its label in `sections`. */
export function formatBlockedUsageReason(
  sections: readonly { label: string; window: RateLimitWindow | null }[],
  blocker: RateLimitWindow | undefined,
  now: number,
  t: Translate
): string | null {
  const resetsAt = blocker ? validResetAt(blocker.resetsAt) : null
  if (resetsAt === null || resetsAt <= now) {
    return null
  }
  const label = sections.find((section) => section.window === blocker)?.label
  if (!label) {
    return null
  }
  return t(
    'statusBar.usage.blockedUntilReset',
    'Blocked until the {{window}} limit resets in {{duration}}',
    { window: label, duration: formatCompactResetDuration(resetsAt - now, t) }
  )
}
