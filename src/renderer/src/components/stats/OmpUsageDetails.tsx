import type {
  OmpUsageBreakdownRow,
  OmpUsageDailyPoint,
  OmpUsageSessionRow,
  OmpUsageSummary
} from '../../../../shared/agent-usage/analytics/omp-usage-types'
import { CodexUsageDailyChart } from './CodexUsageDailyChart'
import { UsageBreakdownSection } from './UsageBreakdownSection'
import { UsageRecentSessionsTable } from './UsageRecentSessionsTable'
import { useTranslate } from '@/i18n/use-translate'

type OmpUsageDetailsProps = {
  daily: OmpUsageDailyPoint[]
  modelBreakdown: OmpUsageBreakdownRow[]
  projectBreakdown: OmpUsageBreakdownRow[]
  recentSessions: OmpUsageSessionRow[]
  summary: OmpUsageSummary | null | undefined
}

export function OmpUsageDetails({
  daily,
  modelBreakdown,
  projectBreakdown,
  recentSessions,
  summary
}: OmpUsageDetailsProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <CodexUsageDailyChart daily={daily} reasoningIncludedInOutput />

      <div className="grid gap-4 xl:grid-cols-2">
        <UsageBreakdownSection
          title={t('auto.components.stats.OmpUsagePane.040c044d39', 'By model')}
          topLabel={t('auto.components.stats.OmpUsagePane.a15206a63a', 'Top model:')}
          topValue={summary?.topModel}
          rows={modelBreakdown.map((row) => ({
            key: row.key,
            label: row.label,
            tokens: row.totalTokens,
            sessions: row.sessions,
            eventsOrTurns: row.events,
            estimatedCostUsd: row.estimatedCostUsd
          }))}
          eventsOrTurns="events"
        />
        <UsageBreakdownSection
          title={t('auto.components.stats.OmpUsagePane.0f0a1684bb', 'By project')}
          topLabel={t('auto.components.stats.OmpUsagePane.048ffe4d65', 'Top project:')}
          topValue={summary?.topProject}
          rows={projectBreakdown.map((row) => ({
            key: row.key,
            label: row.label,
            tokens: row.totalTokens,
            sessions: row.sessions,
            eventsOrTurns: row.events
          }))}
          eventsOrTurns="events"
        />
      </div>

      <UsageRecentSessionsTable
        title={t('auto.components.stats.OmpUsagePane.4799177b1c', 'Recent sessions')}
        description={t(
          'auto.components.stats.OmpUsagePane.81817a641a',
          'Most recent local OMP sessions in this scope.'
        )}
        headings={[
          t('auto.components.stats.OmpUsagePane.d97bdf6e27', 'Last active'),
          t('auto.components.stats.OmpUsagePane.a4738de041', 'Project'),
          t('auto.components.stats.OmpUsagePane.08c78441b7', 'Model'),
          t('auto.components.stats.OmpUsagePane.d416f5cf92', 'Events'),
          t('auto.components.stats.OmpUsagePane.0f2f266c9d', 'Input'),
          t('auto.components.stats.OmpUsagePane.dfc4513657', 'Output'),
          t('auto.components.stats.OmpUsagePane.349f7c3f5c', 'Total')
        ]}
        unknownModel={t('auto.components.stats.OmpUsagePane.362231082f', 'Unknown')}
        rows={recentSessions}
        getActivity={(row) => row.events}
        getTrailingTokens={(row) => row.totalTokens}
      />
    </>
  )
}
