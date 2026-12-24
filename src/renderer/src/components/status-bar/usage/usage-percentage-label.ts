import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { formatCursorUsageBucketLabel } from '../../../../../shared/agent-usage/rate-limits/cursor-usage-buckets'
import {
  getFlaggedScopedSection,
  getTopScopedSection,
  getUsageHeadlineSection,
  usedSections,
  type UsageSection
} from './usage-headline-sections'
import { getBlockedUsageWindows } from '../../../../../shared/agent-usage/rate-limits/rate-limit-spent-windows'
import { formatBalanceOnlyLabel } from './format-compact-extra-usage'
import { formatBlockedUsageReason } from './usage-blocked-reason'
import { isUsageSpent } from './usage-health-tone'
import {
  getDisplayedUsagePercentage,
  type UsagePercentageDisplay
} from '../../../../../shared/agent-usage/display/usage-percentage-display'

const NO_NUMBER = '—'

/** A window's section with its full label, for callers that hold only a shortened one. */
export function fullUsageSection(
  p: ProviderRateLimits,
  window: RateLimitWindow,
  t: Translate
): UsageSection {
  return usedSections(p, t).find((section) => section.window === window) ?? { label: '', window }
}

/** A limit's full name for hover text: "Weekly", "Fable weekly", "Gemini Weekly". */
export function usageLimitName(p: ProviderRateLimits, section: UsageSection, t: Translate): string {
  return section.window === p.fableWeekly
    ? t('statusBar.usage.modelWeekly', '{{model}} weekly', { model: section.label })
    : formatCursorUsageBucketLabel(section.label.replace(' · ', ' '), t)
}

/** "Weekly: 94% used", or "Weekly limit reached · 100% used" in Used and Left alike. */
export function formatUsageReading(
  p: ProviderRateLimits,
  section: UsageSection,
  display: UsagePercentageDisplay,
  t: Translate,
  blockedReason?: string | null
): string {
  const { usedPercent } = section.window
  const limit = usageLimitName(p, section, t)
  const reading = !Number.isFinite(usedPercent)
    ? t('auto.components.status.bar.UsageRosterPanel.notChecked', 'No reading yet')
    : isUsageSpent(usedPercent)
      ? t('statusBar.usage.limitReached', '{{limit}} limit reached · {{usage}}', {
          limit,
          usage: formatUsagePercentageLabel(100, 'used', t)
        })
      : section.window === p.fableWeekly
        ? t(
            'auto.components.status.bar.UsageRosterPanel.modelWeeklyLimit',
            '{{model}} weekly limit: {{usage}}',
            {
              model: section.label,
              usage: formatUsagePercentageLabel(usedPercent, display, t)
            }
          )
        : `${limit}: ${formatUsagePercentageLabel(usedPercent, display, t)}`
  return blockedReason ? `${reading}\n${blockedReason}` : reading
}

/** What a one-line row shows: its headline limit, then the limit flagged beside it. */
export function formatUsageRowReading(
  p: ProviderRateLimits,
  display: UsagePercentageDisplay,
  now: number,
  t: Translate,
  headline = getUsageHeadlineSection(p, t)
): string {
  const scoped = headline ? getFlaggedScopedSection(p, headline, t) : getTopScopedSection(p, t)
  const blocked = getBlockedUsageWindows(p)
  const readings = usedSections(p, t)
    .filter(({ window }) => window === headline?.window || window === scoped?.window)
    .map((section) => {
      const reason = formatBlockedUsageReason(p, blocked.get(section.window), now, t)
      return formatUsageReading(p, section, display, t, reason)
    })
  return readings.join('\n') || formatBalanceOnlyLabel(p, t)
}

export function formatUsagePercentageLabel(
  usedPercent: number,
  display: UsagePercentageDisplay,
  t: Translate = translate
): string {
  if (!Number.isFinite(usedPercent)) {
    return NO_NUMBER
  }
  const percentage = getDisplayedUsagePercentage(usedPercent, display)
  return display === 'used'
    ? t('auto.components.status.bar.usagePercentageLabel.used', '{{value0}}% used', {
        value0: String(percentage)
      })
    : t('auto.components.status.bar.usagePercentageLabel.remaining', '{{value0}}% left', {
        value0: String(percentage)
      })
}

export function formatBareUsagePercentage(
  usedPercent: number,
  display: UsagePercentageDisplay,
  t: Translate = translate
): string {
  if (!Number.isFinite(usedPercent)) {
    return NO_NUMBER
  }
  return t('auto.components.status.bar.usagePercentageLabel.bare', '{{value0}}%', {
    value0: String(getDisplayedUsagePercentage(usedPercent, display))
  })
}
