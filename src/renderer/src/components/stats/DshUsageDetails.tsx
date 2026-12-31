import type {
  DshUsageBreakdownRow,
  DshUsageDailyPoint,
  DshUsageSessionRow,
  DshUsageSummary
} from '#shared/agent-usage/analytics/dsh-usage-types'
import { UsageDailyTokenChart } from '@/components/stats/UsageDailyTokenChart'
import {
  UsageBreakdownSection,
  type UsageBreakdownRow
} from '@/components/stats/UsageBreakdownSection'
import { UsageRecentSessionsTable } from '@/components/stats/UsageRecentSessionsTable'
import { useTranslate } from '@/i18n/use-translate'

type DshUsageDetailsProps = {
  daily: DshUsageDailyPoint[]
  modelBreakdown: DshUsageBreakdownRow[]
  projectBreakdown: DshUsageBreakdownRow[]
  recentSessions: DshUsageSessionRow[]
  summary: DshUsageSummary | null | undefined
}

function toBreakdownRows(rows: DshUsageBreakdownRow[]): UsageBreakdownRow[] {
  return rows.map((row) => ({
    key: row.key,
    label: row.label,
    tokens: row.totalTokens,
    sessions: row.sessions,
    eventsOrTurns: row.events
  }))
}

export function DshUsageDetails({
  daily,
  modelBreakdown,
  projectBreakdown,
  recentSessions,
  summary
}: DshUsageDetailsProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <UsageDailyTokenChart
        key={`${summary?.scope}:${summary?.range}`}
        title={t('auto.components.stats.ClaudeUsageDailyChart.c9f7cd30e9', 'Daily usage')}
        description={t(
          'auto.components.stats.ClaudeUsageDailyChart.059945f71d',
          'Input, output, cache read, and cache write totals by day.'
        )}
        tokensLabel={t('auto.components.stats.ClaudeUsageDailyChart.a7902d3c1d', 'tokens')}
        daily={daily}
        firstSeriesAt="bottom"
        total={(entry) => entry.totalTokens}
        series={[
          {
            key: 'input',
            label: t('auto.components.stats.ClaudeUsageDailyChart.d7fb787e6b', 'Input'),
            value: (entry) =>
              entry.inputTokens - entry.cachedInputTokens - entry.cacheCreationTokens,
            className: 'bg-sky-500/80'
          },
          {
            key: 'output',
            label: t('auto.components.stats.ClaudeUsageDailyChart.7d2efeff5e', 'Output'),
            value: (entry) => entry.outputTokens,
            className: 'bg-emerald-500/80'
          },
          {
            key: 'cache-read',
            label: t('auto.components.stats.ClaudeUsageDailyChart.61c58f8976', 'Cache read'),
            value: (entry) => entry.cachedInputTokens,
            className: 'bg-amber-500/70'
          },
          {
            key: 'cache-write',
            label: t('auto.components.stats.ClaudeUsageDailyChart.2a6360c7cb', 'Cache write'),
            value: (entry) => entry.cacheCreationTokens,
            className: 'bg-fuchsia-500/70'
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
          'stats.dsh.recentSessionsDescription',
          'Most recent local DeepSeek Harness sessions in this scope.'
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
