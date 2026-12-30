import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { UsagePace } from '../../../../../shared/agent-usage/display/usage-pace'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'

export function formatUsagePaceTitle(
  pace: UsagePace | null | undefined,
  display: UsagePercentageDisplay,
  t: Translate = translate
): string | undefined {
  if (!pace) {
    return undefined
  }
  const expected =
    display === 'used'
      ? t('statusBar.usage.pace.expectedUsed', 'Pace: {{percent}}% used', {
          percent: String(pace.expectedPercent)
        })
      : t('statusBar.usage.pace.expectedRemaining', 'Pace: {{percent}}% left', {
          percent: String(pace.expectedPercent)
        })
  if (pace.status === null || pace.deltaPercent === null) {
    return expected
  }
  const comparison =
    pace.status === 'ahead'
      ? t('statusBar.usage.pace.ahead', '{{percent}}% ahead of pace', {
          percent: String(pace.deltaPercent)
        })
      : pace.status === 'behind'
        ? t('statusBar.usage.pace.behind', '{{percent}}% behind pace', {
            percent: String(pace.deltaPercent)
          })
        : t('statusBar.usage.pace.onPace', 'On pace')
  return `${expected} · ${comparison}`
}
