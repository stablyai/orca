import type {
  GrokUsageBreakdownRow,
  GrokUsageTokenTotals,
  GrokUsageSummary
} from '#shared/agent-usage/analytics/grok-usage-types'
import {
  UsageBreakdownSection,
  type UsageBreakdownRow
} from '@/components/stats/UsageBreakdownSection'
import { formatUsageModelLabel, formatUsageProjectLabel } from '@/components/stats/usage-formatters'
import { UsageDailyTokenChart } from '@/components/stats/UsageDailyTokenChart'
import { UsageRecentSessionsTable } from '@/components/stats/UsageRecentSessionsTable'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'

function toBreakdownRow(row: GrokUsageBreakdownRow, label: string): UsageBreakdownRow {
  return {
    key: row.key,
    label,
    tokens: row.totalTokens,
    sessions: row.sessions,
    eventsOrTurns: row.events
  }
}

function unclassified(entry: GrokUsageTokenTotals): number {
  return Math.max(0, entry.totalTokens - entry.inputTokens - entry.outputTokens)
}

export function GrokTokenUsageDetails({
  summary
}: {
  summary: GrokUsageSummary
}): React.JSX.Element {
  const t = useTranslate()
  const daily = useAppStoreKey('grokUsageDaily')
  const modelBreakdown = useAppStoreKey('grokUsageModelBreakdown')
  const projectBreakdown = useAppStoreKey('grokUsageProjectBreakdown')
  const recentSessions = useAppStoreKey('grokUsageRecentSessions')
  return (
    <>
      <UsageDailyTokenChart
        title={t('auto.components.stats.CodexUsageDailyChart.609aa96e8b', 'Daily usage')}
        description={t(
          'auto.components.stats.GrokTokenUsagePane.chartDescription',
          'Turns with only a token total appear as unclassified.'
        )}
        tokensLabel={t('auto.components.stats.CodexUsageDailyChart.e4bdcf0071', 'tokens')}
        daily={daily}
        firstSeriesAt="top"
        total={(entry) => entry.totalTokens}
        series={[
          {
            key: 'input',
            label: t('auto.components.stats.usage.overview.sections.9365b14a4e', 'New input'),
            value: (entry) =>
              Math.max(0, entry.inputTokens - entry.cachedInputTokens - entry.cacheCreationTokens),
            className: 'bg-sky-500/80'
          },
          {
            key: 'output',
            label: t('auto.components.stats.CodexUsageDailyChart.7b596a88b2', 'Output'),
            value: (entry) => Math.max(0, entry.outputTokens - entry.reasoningOutputTokens),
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
            className: 'bg-foreground/75'
          },
          {
            key: 'reasoning',
            label: t('auto.components.stats.CodexUsageDailyChart.1e6f62d7e3', 'Reasoning'),
            value: (entry) => entry.reasoningOutputTokens,
            className: 'bg-fuchsia-500/70'
          },
          ...(unclassified(summary) > 0
            ? [
                {
                  key: 'unclassified',
                  label: t('auto.components.stats.GrokTokenUsagePane.unclassified', 'Unclassified'),
                  value: unclassified,
                  className: 'bg-muted-foreground/40'
                }
              ]
            : [])
        ]}
      />

      <div className="grid gap-4 xl:grid-cols-2">
        <UsageBreakdownSection
          title={t('auto.components.stats.OpenCodeUsagePane.040c044d39', 'By model')}
          topLabel={t('auto.components.stats.OpenCodeUsagePane.a15206a63a', 'Top model:')}
          topValue={summary.topModel ? formatUsageModelLabel(summary.topModel) : null}
          rows={modelBreakdown.map((row) => toBreakdownRow(row, formatUsageModelLabel(row.label)))}
          eventsOrTurns="turns"
        />
        <UsageBreakdownSection
          title={t('auto.components.stats.OpenCodeUsagePane.0f0a1684bb', 'By project')}
          topLabel={t('auto.components.stats.OpenCodeUsagePane.048ffe4d65', 'Top project:')}
          topValue={summary.topProject ? formatUsageProjectLabel(summary.topProject) : null}
          rows={projectBreakdown.map((row) =>
            toBreakdownRow(row, formatUsageProjectLabel(row.label))
          )}
          eventsOrTurns="turns"
        />
      </div>

      <UsageRecentSessionsTable
        title={t('auto.components.stats.OpenCodeUsagePane.4799177b1c', 'Recent sessions')}
        description={t(
          'auto.components.stats.GrokTokenUsagePane.recentSessions',
          'Showing the {{count}} most recent Grok Build sessions in this scope.',
          {
            count: recentSessions.length,
            defaultValue_one: 'Showing the most recent Grok Build session in this scope.'
          }
        )}
        headings={[
          t('auto.components.stats.OpenCodeUsagePane.d97bdf6e27', 'Last active'),
          t('auto.components.stats.OpenCodeUsagePane.a4738de041', 'Project'),
          t('auto.components.stats.OpenCodeUsagePane.08c78441b7', 'Model'),
          t('auto.components.stats.ClaudeUsagePane.0f03975d59', 'Turns'),
          t('auto.components.stats.OpenCodeUsagePane.0f2f266c9d', 'Input'),
          t('auto.components.stats.OpenCodeUsagePane.dfc4513657', 'Output'),
          t('auto.components.stats.OpenCodeUsagePane.349f7c3f5c', 'Total')
        ]}
        unknownModel={t('auto.components.stats.OpenCodeUsagePane.362231082f', 'Unknown')}
        rows={recentSessions}
        getActivity={(row) => row.events}
        getTrailingTokens={(row) => row.totalTokens}
        hasTokenBreakdown={(row) => row.inputTokens + row.outputTokens > 0}
      />
    </>
  )
}
