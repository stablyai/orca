import { getIntlLocale } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { validResetAt } from '../../../../../shared/agent-usage/rate-limits/rate-limit-reset-format'
import {
  formatPoolGroupLabel,
  isGroupedUsagePool
} from '../../../../../shared/agent-usage/display/grouped-usage-pool'
import { WEEKLY_WINDOW_MINUTES } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { formatCompactResetDuration, formatWindowLabel } from './rate-limit-window-localized-label'

// Mid-sentence name: the window word is lowercased, a pool's group name keeps its case.
function formatBlockerName(p: ProviderRateLimits, blocker: RateLimitWindow, t: Translate): string {
  const word =
    blocker === p.monthly
      ? t('auto.components.status.bar.tooltip.7f7f208060', 'Monthly')
      : blocker.windowMinutes === WEEKLY_WINDOW_MINUTES
        ? t('auto.components.status.bar.tooltip.252c096536', 'Weekly')
        : formatWindowLabel(blocker.windowMinutes)
  const lower = word.toLocaleLowerCase(getIntlLocale())
  return isGroupedUsagePool(blocker)
    ? `${formatPoolGroupLabel(blocker.group, p.buckets ?? [])} ${lower}`
    : lower
}

/** Hover reason for a blocked window; none once the spent window's known reset has passed. */
export function formatBlockedUsageReason(
  p: ProviderRateLimits,
  blocker: RateLimitWindow | undefined,
  now: number,
  t: Translate
): string | null {
  if (!blocker) {
    return null
  }
  const resetsAt = validResetAt(blocker.resetsAt)
  if (resetsAt !== null && resetsAt <= now) {
    return null
  }
  const window = formatBlockerName(p, blocker, t)
  return resetsAt === null
    ? t('statusBar.usage.blockedUntilResetUnknown', 'Blocked until the {{window}} limit resets', {
        window
      })
    : t(
        'statusBar.usage.blockedUntilReset',
        'Blocked until the {{window}} limit resets in {{duration}}',
        { window, duration: formatCompactResetDuration(resetsAt - now, t) }
      )
}
