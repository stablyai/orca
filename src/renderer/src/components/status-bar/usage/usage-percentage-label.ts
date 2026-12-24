import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { formatCursorUsageBucketLabel } from '../../../../../shared/agent-usage/rate-limits/cursor-usage-buckets'
import { isGroupedUsagePool } from '../../../../../shared/agent-usage/display/grouped-usage-pool'
import { formatPoolCardLabel } from './usage-pool-label'
import { usedSections, type UsageSection } from './usage-headline-sections'
import { isUsageSpent } from './usage-health-tone'
import {
  getDisplayedUsagePercentage,
  type UsagePercentageDisplay
} from '../../../../../shared/agent-usage/display/usage-percentage-display'

const NO_NUMBER = '—'

/** A limit's full name for hover text: "Weekly", "Fable weekly", "Gemini Weekly". */
export function usageLimitName(p: ProviderRateLimits, section: UsageSection, t: Translate): string {
  if (isGroupedUsagePool(section.window)) {
    return formatPoolCardLabel(section.window, p.buckets ?? [], t).replace(' · ', ' ')
  }
  const label = usedSections(p, t).find(({ window }) => window === section.window)?.label
  return section.window === p.fableWeekly
    ? t('statusBar.usage.modelWeekly', '{{model}} weekly', { model: label ?? section.label })
    : formatCursorUsageBucketLabel(label ?? section.label, t)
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
            { model: 'Fable', usage: formatUsagePercentageLabel(usedPercent, display, t) }
          )
        : `${limit}: ${formatUsagePercentageLabel(usedPercent, display, t)}`
  return blockedReason ? `${reading}\n${blockedReason}` : reading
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
