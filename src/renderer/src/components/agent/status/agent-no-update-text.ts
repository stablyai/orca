import { agentStatusEvidenceObservedAt } from '../../../../../shared/agent-status/contracts/agent-status-freshness'
import { getIntlLocaleForCopy } from '@/i18n/i18n'
import { formatUiNarrowDuration } from '@/i18n/relative-time-format'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import type { Translate } from '@/i18n/use-translate'

/** Shared agentNoUpdateLabel, worded in the UI language. */
export function agentNoUpdateText(
  entry: Parameters<typeof agentStatusEvidenceObservedAt>[0],
  now: number,
  t: Translate
): string {
  const observedAt = agentStatusEvidenceObservedAt(entry)
  const locale = getIntlLocaleForCopy('auto.components.dashboard.DashboardAgentRow.noUpdateIn')
  return t('auto.components.dashboard.DashboardAgentRow.noUpdateIn', 'No update in {{duration}}', {
    // Why: a child whose stream just dropped is silent for under a minute; keep the shared label's "0m" there, not "now".
    duration:
      now - observedAt < 60_000
        ? formatUiNarrowDuration(0, 'minute', locale)
        : formatUiShortTimeAgo(observedAt, locale, now)
  })
}
