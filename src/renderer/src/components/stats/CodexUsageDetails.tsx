import type {
  CodexUsageBreakdownRow,
  CodexUsageDailyPoint,
  CodexUsageSessionRow,
  CodexUsageSummary
} from '../../../../shared/agent-usage/analytics/codex-usage-types'
import type { ResolvedCodexUsageRow } from '#shared/agent-usage/pricing/custom-model-pricing'
import { CodexUsageDailyChart } from './CodexUsageDailyChart'
import type { ModelPricingDraftRequest } from './ModelPricingDialog'
import { UsageBreakdownSection } from './UsageBreakdownSection'
import { UsageRecentSessionsTable } from './UsageRecentSessionsTable'
import { useTranslate } from '@/i18n/use-translate'

type CodexUsageDetailsProps = {
  daily: CodexUsageDailyPoint[]
  modelBreakdown: ResolvedCodexUsageRow[]
  projectBreakdown: CodexUsageBreakdownRow[]
  recentSessions: CodexUsageSessionRow[]
  summary: CodexUsageSummary | null | undefined
  onConfigureModelPricing?: (draft: ModelPricingDraftRequest) => void
}

export function CodexUsageDetails({
  daily,
  modelBreakdown,
  projectBreakdown,
  recentSessions,
  summary,
  onConfigureModelPricing
}: CodexUsageDetailsProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <CodexUsageDailyChart daily={daily} reasoningIncludedInOutput />

      <div className="grid gap-4 xl:grid-cols-2">
        <UsageBreakdownSection
          title={t('auto.components.stats.CodexUsagePane.5a0d1d69cd', 'By model')}
          topLabel={t('auto.components.stats.CodexUsagePane.95d2d89285', 'Top model:')}
          topValue={summary?.topModel}
          rows={modelBreakdown.map((row) => ({
            key: row.key,
            label: row.label,
            tokens: row.totalTokens,
            sessions: row.sessions,
            eventsOrTurns: row.events,
            hasInferredPricing: row.hasInferredPricing && row.pricingSource !== 'custom',
            estimatedCostUsd: row.estimatedCostUsd,
            pricingSource: row.pricingSource,
            isExplicitZeroRate: row.isExplicitZeroRate,
            canConfigurePricing: row.key !== 'unknown'
          }))}
          eventsOrTurns="events"
          onConfigureModelPricing={
            onConfigureModelPricing
              ? (row) => onConfigureModelPricing({ modelId: row.key, provider: 'codex' })
              : undefined
          }
        />
        <UsageBreakdownSection
          title={t('auto.components.stats.CodexUsagePane.b98718aaab', 'By project')}
          topLabel={t('auto.components.stats.CodexUsagePane.829ee743f2', 'Top project:')}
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
        title={t('auto.components.stats.CodexUsagePane.0cb0983c07', 'Recent sessions')}
        description={t(
          'auto.components.stats.CodexUsagePane.0bd8655475',
          'Most recent local Codex sessions in this scope.'
        )}
        headings={[
          t('auto.components.stats.CodexUsagePane.0c36b100be', 'Last active'),
          t('auto.components.stats.CodexUsagePane.1a65900aea', 'Project'),
          t('auto.components.stats.CodexUsagePane.c2478bcc3c', 'Model'),
          t('auto.components.stats.CodexUsagePane.bd0822ca47', 'Events'),
          t('auto.components.stats.CodexUsagePane.3acc582214', 'Input'),
          t('auto.components.stats.CodexUsagePane.bbd20344b8', 'Output'),
          t('auto.components.stats.CodexUsagePane.e0b988599d', 'Total')
        ]}
        unknownModel={t('auto.components.stats.CodexUsagePane.bf6cf2d4dd', 'Unknown')}
        rows={recentSessions}
        getActivity={(row) => row.events}
        getTrailingTokens={(row) => row.totalTokens}
        getModelSuffix={(row) => (row.hasInferredPricing ? ' *' : '')}
      />
    </>
  )
}
