import type {
  AntigravityUsageBreakdownRow,
  AntigravityUsageDailyPoint,
  AntigravityUsageSessionRow,
  AntigravityUsageSummary
} from '../../../../shared/agent-usage/analytics/antigravity-usage-types'
import { UsageBreakdownSection, type UsageBreakdownRow } from './UsageBreakdownSection'
import { UsageDailyTokenChart } from './UsageDailyTokenChart'
import { UsageRecentSessionsTable } from './UsageRecentSessionsTable'
import { useTranslate } from '@/i18n/use-translate'

type AntigravityUsageDetailsProps = {
  daily: AntigravityUsageDailyPoint[]
  modelBreakdown: AntigravityUsageBreakdownRow[]
  projectBreakdown: AntigravityUsageBreakdownRow[]
  recentSessions: AntigravityUsageSessionRow[]
  summary: AntigravityUsageSummary | null | undefined
}

function toBreakdownRows(rows: AntigravityUsageBreakdownRow[]): UsageBreakdownRow[] {
  return rows.map((row) => ({
    key: row.key,
    label: row.label,
    tokens: row.totalTokens,
    sessions: row.sessions,
    eventsOrTurns: row.events
  }))
}

export function AntigravityUsageDetails({
  daily,
  modelBreakdown,
  projectBreakdown,
  recentSessions,
  summary
}: AntigravityUsageDetailsProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <UsageDailyTokenChart
        title={t('auto.components.stats.CodexUsageDailyChart.609aa96e8b', 'Daily usage')}
        description={t(
          'auto.components.stats.AntigravityUsageDetails.dailyDescription',
          'Input, cached input, and output totals by day.'
        )}
        tokensLabel={t('auto.components.stats.CodexUsageDailyChart.e4bdcf0071', 'tokens')}
        daily={daily}
        firstSeriesAt="top"
        total={(entry) => entry.totalTokens}
        series={[
          {
            key: 'input',
            label: t('auto.components.stats.CodexUsageDailyChart.99a91d3143', 'Input'),
            value: (entry) => entry.inputTokens,
            className: 'bg-sky-500/80'
          },
          {
            key: 'cache',
            label: t('auto.components.stats.CodexUsageDailyChart.cacheRead', 'Cache read'),
            value: (entry) => entry.cachedInputTokens,
            className: 'bg-amber-500/80'
          },
          {
            key: 'output',
            label: t('auto.components.stats.CodexUsageDailyChart.output', 'Output'),
            value: (entry) => entry.outputTokens,
            className: 'bg-emerald-500/80'
          }
        ]}
      />

      <div className="grid gap-4 xl:grid-cols-2">
        <UsageBreakdownSection
          title={t('auto.components.stats.OpenCodeUsagePane.040c044d39', 'By model')}
          topLabel={t('auto.components.stats.OpenCodeUsagePane.a15206a63a', 'Top model:')}
          topValue={summary?.topModel}
          rows={toBreakdownRows(modelBreakdown)}
          eventsOrTurns="events"
        />
        <UsageBreakdownSection
          title={t('auto.components.stats.OpenCodeUsagePane.0f0a1684bb', 'By project')}
          topLabel={t('auto.components.stats.OpenCodeUsagePane.048ffe4d65', 'Top project:')}
          topValue={summary?.topProject}
          rows={toBreakdownRows(projectBreakdown)}
          eventsOrTurns="events"
        />
      </div>

      <UsageRecentSessionsTable
        title={t('auto.components.stats.OpenCodeUsagePane.4799177b1c', 'Recent sessions')}
        description={t(
          'auto.components.stats.AntigravityUsagePane.recentSessionsDescription',
          'Most recent local Antigravity sessions in this scope.'
        )}
        headings={[
          t('auto.components.stats.OpenCodeUsagePane.d97bdf6e27', 'Last active'),
          t('auto.components.stats.OpenCodeUsagePane.a4738de041', 'Project'),
          t('auto.components.stats.OpenCodeUsagePane.08c78441b7', 'Model'),
          t('auto.components.stats.OpenCodeUsagePane.d416f5cf92', 'Events'),
          t('auto.components.stats.OpenCodeUsagePane.0f2f266c9d', 'Input'),
          t('auto.components.stats.OpenCodeUsagePane.dfc4513657', 'Output'),
          t('auto.components.stats.OpenCodeUsagePane.349f7c3f5c', 'Total')
        ]}
        unknownModel={t('auto.components.stats.OpenCodeUsagePane.362231082f', 'Unknown')}
        rows={recentSessions}
        getActivity={(row) => row.events}
        getTrailingTokens={(row) => row.totalTokens}
      />
    </>
  )
}
