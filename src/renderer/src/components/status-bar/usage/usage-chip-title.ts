import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { getProviderDisplayName } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { formatPrepaidBalanceSummary } from '../../../../../shared/agent-usage/display/prepaid-balance-format'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { validResetAt } from './usage-reset-caption'
import type { Translate } from '@/i18n/use-translate'
import type { StatusBarUsageSection } from '../composition/status-bar-usage-sections'
import { formatUsagePercentageLabel } from './usage-percentage-label'

/**
 * What a compact chip stands for, named in full: "Claude Fable 96% used", "Cursor Models 64% used".
 * Reuse the visible sections so the title describes both Gemini windows.
 */
export function formatUsageChipTitle(
  p: ProviderRateLimits,
  sections: StatusBarUsageSection[],
  display: UsagePercentageDisplay,
  t: Translate
): string {
  const providerName = getProviderDisplayName(p.provider)
  if (!sections.length) {
    return p.prepaidBalance
      ? `${providerName} ${formatPrepaidBalanceSummary(p.prepaidBalance)}`
      : providerName
  }
  return sections
    .map((section) => {
      const name = section.label
      const subject =
        !name || name.startsWith(providerName) ? name || providerName : `${providerName} ${name}`
      const value = `${subject} ${formatUsagePercentageLabel(section.window.usedPercent, display, t)}`
      const at = validResetAt(section.window.resetsAt)
      if (!section.compactUnit || at == null) {
        return value
      }
      const reset = t('auto.components.settings.CopilotAccountsSection.resets', 'Resets {{when}}', {
        when: uiDateTimeFormat({
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit'
        }).format(at)
      })
      return `${value} · ${reset}`
    })
    .join('\n')
}
