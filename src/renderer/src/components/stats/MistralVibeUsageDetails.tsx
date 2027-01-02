import type {
  MistralVibeUsageBreakdownRow,
  MistralVibeUsageDailyPoint,
  MistralVibeUsageSessionRow,
  MistralVibeUsageSummary
} from '#shared/agent-usage/analytics/mistral-vibe-usage-types'
import { MistralVibeDailyChart } from './MistralVibeDailyChart'
import { UsageBreakdownSection, type UsageBreakdownRow } from './UsageBreakdownSection'
import { UsageRecentSessionsTable } from './UsageRecentSessionsTable'
import { vibeCostLabel } from './vibe-cost-label'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'

type MistralVibeUsageDetailsProps = {
  daily: MistralVibeUsageDailyPoint[]
  modelBreakdown: MistralVibeUsageBreakdownRow[]
  projectBreakdown: MistralVibeUsageBreakdownRow[]
  recentSessions: MistralVibeUsageSessionRow[]
  summary: MistralVibeUsageSummary | null | undefined
}

function toBreakdownRows(
  rows: MistralVibeUsageBreakdownRow[],
  t: Translate,
  intlLocale: string
): UsageBreakdownRow[] {
  return rows.map((row) => ({
    key: row.key,
    label: row.label,
    costLabel: vibeCostLabel(row, t, intlLocale),
    tokens: row.totalTokens,
    sessions: row.sessions,
    eventsOrTurns: row.events
  }))
}

export function MistralVibeUsageDetails({
  daily,
  modelBreakdown,
  projectBreakdown,
  recentSessions,
  summary
}: MistralVibeUsageDetailsProps): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  return (
    <>
      <MistralVibeDailyChart daily={daily} />

      <div className="grid gap-4 @2xl:grid-cols-2">
        <UsageBreakdownSection
          title={t('auto.components.stats.OpenCodeUsagePane.040c044d39', 'By model')}
          topLabel={t('auto.components.stats.OpenCodeUsagePane.a15206a63a', 'Top model:')}
          topValue={summary?.topModel}
          rows={toBreakdownRows(modelBreakdown, t, intlLocale)}
          eventsOrTurns="turns"
        />
        <UsageBreakdownSection
          title={t('auto.components.stats.OpenCodeUsagePane.0f0a1684bb', 'By project')}
          topLabel={t('auto.components.stats.OpenCodeUsagePane.048ffe4d65', 'Top project:')}
          topValue={summary?.topProject}
          rows={toBreakdownRows(projectBreakdown, t, intlLocale)}
          eventsOrTurns="turns"
        />
      </div>

      <UsageRecentSessionsTable
        title={t('auto.components.stats.OpenCodeUsagePane.4799177b1c', 'Recent sessions')}
        description={t(
          'auto.components.stats.MistralVibeUsagePane.recentSessionsDescription',
          'Lifetime usage in this scope for sessions last active in the selected range.'
        )}
        headings={[
          t('auto.components.stats.OpenCodeUsagePane.d97bdf6e27', 'Last active'),
          t('auto.components.stats.OpenCodeUsagePane.a4738de041', 'Project'),
          t('auto.components.stats.OpenCodeUsagePane.08c78441b7', 'Model'),
          t('auto.components.stats.MistralVibeUsageDetails.turns', 'Recorded turns'),
          t('auto.components.stats.OpenCodeUsagePane.0f2f266c9d', 'Input'),
          t('auto.components.stats.OpenCodeUsagePane.dfc4513657', 'Output'),
          t('auto.components.stats.OpenCodeUsagePane.603504ee3b', 'Cached input')
        ]}
        unknownModel={t('auto.components.stats.OpenCodeUsagePane.362231082f', 'Unknown')}
        rows={recentSessions}
        getActivity={(row) => row.events}
        getModelSuffix={(row) => ` · ${vibeCostLabel(row, t, intlLocale)}`}
        getTrailingTokens={(row) => row.cachedInputTokens}
      />
    </>
  )
}
