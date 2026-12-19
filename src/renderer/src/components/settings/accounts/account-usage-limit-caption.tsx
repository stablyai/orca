import { TriangleAlert } from 'lucide-react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { clampUsedPercent } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  shortUsageLabel,
  type UsageSection,
  usedSections
} from '../../status-bar/usage/usage-headline-sections'
import { getUsageHealthTone } from '../../status-bar/usage/usage-health-tone'
import { formatResetsInCaption, validResetAt } from '../../status-bar/usage/usage-reset-caption'
import { useResetCountdownClock } from '../../status-bar/usage/useResetCountdownClock'

/** The tightest window once it nears its limit, otherwise the one that resets soonest. */
function captionSection(sections: UsageSection[]): UsageSection | undefined {
  const tightest = [...sections].sort(
    (a, b) => clampUsedPercent(b.window.usedPercent) - clampUsedPercent(a.window.usedPercent)
  )[0]
  if (tightest && getUsageHealthTone(tightest.window.usedPercent) !== 'healthy') {
    return tightest
  }
  return sections
    .filter((section) => validResetAt(section.window.resetsAt) !== null)
    .sort((a, b) => Number(a.window.resetsAt) - Number(b.window.resetsAt))[0]
}

export function AccountUsageLimitCaption({
  limits
}: {
  limits: ProviderRateLimits
}): React.JSX.Element | null {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const sections = usedSections(limits, t)
  const now = useResetCountdownClock(sections.map((section) => section.window.resetsAt))
  if (limits.status === 'error') {
    return null
  }
  // A window whose reset already passed holds a stale percentage.
  const current = sections.filter((section) => {
    const resetsAt = validResetAt(section.window.resetsAt)
    return Number.isFinite(section.window.usedPercent) && (resetsAt === null || resetsAt > now)
  })
  const section = captionSection(current)
  if (!section) {
    return null
  }
  const tone = getUsageHealthTone(section.window.usedPercent)
  const warning =
    tone === 'healthy'
      ? null
      : clampUsedPercent(section.window.usedPercent) >= 100
        ? t('accounts.usageLimit.reached', 'Limit reached')
        : t('accounts.usageLimit.near', 'Near limit')
  const reset = formatResetsInCaption(section.window.resetsAt, now, intlLocale, t)
  if (!warning && !reset) {
    return null
  }
  return (
    <span
      className={cn(
        'col-span-3 min-w-0 text-muted-foreground',
        tone === 'warning' && 'text-status-warning-foreground',
        tone === 'urgent' && 'text-destructive'
      )}
    >
      {warning ? (
        <TriangleAlert aria-hidden className="mr-1 inline-block size-3 align-[-2px]" />
      ) : null}
      <span>
        {[warning, shortUsageLabel(limits, section, false, t), reset].filter(Boolean).join(' · ')}
      </span>
    </span>
  )
}
