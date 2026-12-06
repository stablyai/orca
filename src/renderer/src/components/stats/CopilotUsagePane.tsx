import { usageFailureMessage } from './usage-failure-message'
import { useUsageObservation } from '../../store/slices/usage/use-usage-observation'
import { Activity, Brain, Coins, DatabaseZap, FolderKanban, Sigma, Sparkles } from 'lucide-react'
import type {
  CopilotUsageRange,
  CopilotUsageScope
} from '../../../../shared/agent-usage/analytics/copilot-usage-types'
import { useAppStore } from '../../store'
import { ClaudeUsageLoadingState } from './ClaudeUsageLoadingState'
import { CopilotUsageDetails } from './CopilotUsageDetails'
import { StatCard } from './StatCard'
import { UsageFilterRadioGroup, UsageTrackingPaneShell } from './UsageTrackingPaneShell'
import { formatCost, formatTokens, formatUpdatedAt } from './usage-formatters'
import { unpricedCostLabel } from './unpriced-cost-label'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'

const RANGE_OPTIONS: CopilotUsageRange[] = ['7d', '30d', '90d', 'all']
const SCOPE_OPTIONS: { value: CopilotUsageScope; label: string }[] = [
  {
    value: 'orca',
    get label() {
      return translate('auto.components.stats.OpenCodeUsagePane.e04c58327c', 'Orca worktrees only')
    }
  },
  {
    value: 'all',
    get label() {
      return translate('auto.components.stats.CopilotUsagePane.scopeAll', 'All local Copilot usage')
    }
  }
]
const RANGE_LABELS: Record<CopilotUsageRange, string> = {
  get '7d'() {
    return translate('auto.components.stats.OpenCodeUsagePane.rangeLast7Days', 'Last 7 days')
  },
  get '30d'() {
    return translate('auto.components.stats.OpenCodeUsagePane.rangeLast30Days', 'Last 30 days')
  },
  get '90d'() {
    return translate('auto.components.stats.OpenCodeUsagePane.rangeLast90Days', 'Last 90 days')
  },
  get all() {
    return translate('auto.components.stats.OpenCodeUsagePane.rangeAllTime', 'All time')
  }
}

export function CopilotUsagePane(): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const scanState = useAppStore((state) => state.copilotUsageScanState)
  const failure = useAppStore((state) => state.copilotUsageFailure)
  const failureMessage = usageFailureMessage(failure, t)
  const summary = useAppStore((state) => state.copilotUsageSummary)
  const daily = useAppStore((state) => state.copilotUsageDaily)
  const modelBreakdown = useAppStore((state) => state.copilotUsageModelBreakdown)
  const projectBreakdown = useAppStore((state) => state.copilotUsageProjectBreakdown)
  const recentSessions = useAppStore((state) => state.copilotUsageRecentSessions)
  const scope = useAppStore((state) => state.copilotUsageScope)
  const range = useAppStore((state) => state.copilotUsageRange)
  const observeCopilotUsage = useAppStore((state) => state.observeCopilotUsage)
  const setCopilotUsageEnabled = useAppStore((state) => state.setCopilotUsageEnabled)
  const refreshCopilotUsage = useAppStore((state) => state.refreshCopilotUsage)
  const setCopilotUsageScope = useAppStore((state) => state.setCopilotUsageScope)
  const setCopilotUsageRange = useAppStore((state) => state.setCopilotUsageRange)
  const recordFeatureInteraction = useAppStore((state) => state.recordFeatureInteraction)

  useUsageObservation(observeCopilotUsage)

  const handleSetEnabled = (enabled: boolean): void => {
    recordFeatureInteraction('usage-tracking')
    void setCopilotUsageEnabled(enabled)
  }

  const title = t('auto.components.stats.CopilotUsagePane.title', 'Copilot Usage Tracking')
  const enableLabel = t(
    'auto.components.stats.CopilotUsagePane.enableLabel',
    'Enable Copilot usage analytics'
  )

  if (scanState?.hostUnsupported) {
    // An older remote host has no Copilot provider; there is nothing to enable or retry there.
    return (
      <section className="rounded-lg border border-dashed border-border/60 bg-card/30 px-4 py-5">
        <h3 className="text-sm font-semibold text-foreground">{title}</h3>
        <p className="mt-1 text-sm text-muted-foreground">
          {t(
            'auto.components.stats.CopilotUsagePane.hostUnsupported',
            'This host runs an older Orca version without Copilot usage analytics. Update Orca on the host to see Copilot usage here.'
          )}
        </p>
      </section>
    )
  }

  if (!scanState?.enabled) {
    return (
      <UsageTrackingPaneShell
        enabled={false}
        failure={failureMessage}
        stateKnown={scanState !== null}
        retry={{ label: t('usage.failure.retry', 'Refresh'), onRefresh: refreshCopilotUsage }}
        title={title}
        disabledDescription={t(
          'auto.components.stats.CopilotUsagePane.disabledDescription',
          'Reads the local Copilot CLI session-store database (read-only) for token and session analytics. No network access.'
        )}
        enableLabel={enableLabel}
        onEnabledChange={handleSetEnabled}
      />
    )
  }

  if (
    !failureMessage &&
    !summary &&
    (scanState.isScanning || scanState.lastScanCompletedAt === null)
  ) {
    return (
      <ClaudeUsageLoadingState
        title={title}
        summaryCardCount={7}
        summaryGridClassName="md:grid-cols-3"
      />
    )
  }

  const hasAnyData = summary?.hasAnyCopilotData ?? scanState.hasAnyCopilotData

  return (
    <UsageTrackingPaneShell
      enabled
      failure={failureMessage}
      title={title}
      status={
        <>
          {formatUpdatedAt(scanState.lastScanCompletedAt, t, intlLocale)}
          {scanState.lastScanError
            ? t(
                'auto.components.stats.OpenCodeUsagePane.6cc7782458',
                ' • Last scan error: {{value0}}',
                { value0: scanState.lastScanError }
              )
            : ''}
        </>
      }
      isRefreshing={scanState.isScanning}
      hasData={hasAnyData}
      enableLabel={enableLabel}
      optionsLabel={t(
        'auto.components.stats.CopilotUsagePane.optionsLabel',
        'Copilot usage options'
      )}
      filtersLabel={t('auto.components.stats.OpenCodeUsagePane.01583b30aa', 'Filters')}
      refreshAriaLabel={t(
        'auto.components.stats.CopilotUsagePane.refreshAriaLabel',
        'Refresh Copilot usage'
      )}
      refreshLabel={t('auto.components.stats.OpenCodeUsagePane.603cd138dc', 'Refresh')}
      filterSections={[
        <UsageFilterRadioGroup
          key="scope"
          label={t('auto.components.stats.OpenCodeUsagePane.40d283c837', 'Scope')}
          value={scope}
          options={SCOPE_OPTIONS}
          onValueChange={(value) => void setCopilotUsageScope(value)}
        />,
        <UsageFilterRadioGroup
          key="range"
          label={t('auto.components.stats.OpenCodeUsagePane.b5ed5c9fd0', 'Range')}
          value={range}
          options={RANGE_OPTIONS.map((value) => ({ value, label: RANGE_LABELS[value] }))}
          onValueChange={(value) => void setCopilotUsageRange(value)}
        />
      ]}
      selectionSummary={
        <>
          {SCOPE_OPTIONS.find((option) => option.value === scope)?.label} • {RANGE_LABELS[range]}
        </>
      }
      emptyMessage={t(
        'auto.components.stats.CopilotUsagePane.emptyMessage',
        'No local Copilot usage found yet for this scope.'
      )}
      onEnabledChange={handleSetEnabled}
      onRefresh={() => void refreshCopilotUsage()}
    >
      <>
        <div className="grid gap-3 md:grid-cols-3">
          <StatCard
            label={t('auto.components.stats.OpenCodeUsagePane.d637a892ed', 'Input tokens')}
            value={formatTokens(summary?.inputTokens ?? 0, intlLocale)}
            icon={<Sparkles className="size-4" />}
          />
          <StatCard
            label={t('auto.components.stats.OpenCodeUsagePane.7aa4d8ce35', 'Output tokens')}
            value={formatTokens(summary?.outputTokens ?? 0, intlLocale)}
            icon={<Activity className="size-4" />}
          />
          <StatCard
            label={t('auto.components.stats.OpenCodeUsagePane.603504ee3b', 'Cached input')}
            value={formatTokens(summary?.cachedInputTokens ?? 0, intlLocale)}
            icon={<DatabaseZap className="size-4" />}
          />
          <StatCard
            label={t('auto.components.stats.OpenCodeUsagePane.5a65d68b77', 'Reasoning output')}
            value={formatTokens(summary?.reasoningOutputTokens ?? 0, intlLocale)}
            icon={<Brain className="size-4" />}
          />
          <StatCard
            label={t('auto.components.stats.OpenCodeUsagePane.7e9433469a', 'Sessions / Events')}
            value={`${(summary?.sessions ?? 0).toLocaleString(intlLocale)} / ${(summary?.events ?? 0).toLocaleString(intlLocale)}`}
            icon={<FolderKanban className="size-4" />}
          />
          <StatCard
            label={t('auto.components.stats.UsageOverviewPane.3887b94ce5', 'Total tokens')}
            value={formatTokens(summary?.totalTokens ?? 0, intlLocale)}
            icon={<Sigma className="size-4" />}
          />
          <StatCard
            label={unpricedCostLabel(
              t('auto.components.stats.ClaudeUsagePane.b26d4ddb58', 'Est. API-equivalent cost'),
              summary,
              t
            )}
            value={formatCost(summary?.estimatedCostUsd ?? null)}
            icon={<Coins className="size-4" />}
          />
        </div>
        <p className="px-1 text-xs text-muted-foreground">
          {t(
            'auto.components.stats.CopilotUsagePane.costNote',
            'Estimated cost uses public API list prices for the model Copilot routed; GitHub premium-request and subscription billing are separate.'
          )}
        </p>

        <CopilotUsageDetails
          daily={daily}
          modelBreakdown={modelBreakdown}
          projectBreakdown={projectBreakdown}
          recentSessions={recentSessions}
          summary={summary}
        />
      </>
    </UsageTrackingPaneShell>
  )
}
