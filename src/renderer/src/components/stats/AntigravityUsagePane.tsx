import { usageFailureMessage } from './usage-failure-message'
import { useUsageObservation } from '../../store/slices/usage/use-usage-observation'
import { Activity, Brain, DatabaseZap, FolderKanban, Sigma, Sparkles } from 'lucide-react'
import type {
  AntigravityUsageCoverage,
  AntigravityUsageRange,
  AntigravityUsageScope
} from '../../../../shared/agent-usage/analytics/antigravity-usage-types'
import { useAppStore } from '../../store'
import { ClaudeUsageLoadingState } from './ClaudeUsageLoadingState'
import { AntigravityUsageDetails } from './AntigravityUsageDetails'
import { StatCard } from './StatCard'
import { UsageFilterRadioGroup, UsageTrackingPaneShell } from './UsageTrackingPaneShell'
import { formatReasoningTokens, formatTokens, formatUpdatedAt } from './usage-formatters'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

// Why: generic labels reuse the OpenCode pane's keys so both panes share one translation.
const RANGE_OPTIONS: AntigravityUsageRange[] = ['7d', '30d', '90d', 'all']
const RANGE_LABELS: Record<AntigravityUsageRange, string> = {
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

function ScanCoverage({ unavailable, undated }: AntigravityUsageCoverage) {
  const t = useTranslate()
  const locale = useIntlLocale()
  if (!unavailable && !undated) {
    return null
  }
  const details = [
    t('usage.antigravity.beforeFilters', 'Before filters'),
    unavailable > 0 &&
      t('usage.antigravity.unavailable', 'Sources that could not be refreshed ({{value}})', {
        value: unavailable.toLocaleString(locale)
      }),
    undated > 0 &&
      t('usage.antigravity.undated', 'Undated events excluded ({{value}})', {
        value: undated.toLocaleString(locale)
      })
  ]
  return <span className="mt-1 block">{details.filter(Boolean).join(' • ')}</span>
}

export function AntigravityUsagePane(): React.JSX.Element {
  const provider = 'Antigravity'
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const scopeOptions: { value: AntigravityUsageScope; label: string }[] = [
    {
      value: 'orca',
      label: t('auto.components.stats.OpenCodeUsagePane.e04c58327c', 'Orca worktrees only')
    },
    {
      value: 'all',
      label: t('usage.measured.scopeAll', 'All local {{provider}} usage', { provider })
    }
  ]
  const scanState = useAppStore((state) => state.antigravityUsageScanState)
  const failure = useAppStore((state) => state.antigravityUsageFailure)
  const failureMessage = usageFailureMessage(failure, t)
  const summary = useAppStore((state) => state.antigravityUsageSummary)
  const daily = useAppStore((state) => state.antigravityUsageDaily)
  const modelBreakdown = useAppStore((state) => state.antigravityUsageModelBreakdown)
  const projectBreakdown = useAppStore((state) => state.antigravityUsageProjectBreakdown)
  const recentSessions = useAppStore((state) => state.antigravityUsageRecentSessions)
  const scope = useAppStore((state) => state.antigravityUsageScope)
  const range = useAppStore((state) => state.antigravityUsageRange)
  const observeUsage = appStoreActions.observeAntigravityUsage
  const setUsageEnabled = appStoreActions.setAntigravityUsageEnabled
  const refreshUsage = appStoreActions.refreshAntigravityUsage
  const setUsageScope = appStoreActions.setAntigravityUsageScope
  const setUsageRange = appStoreActions.setAntigravityUsageRange
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction

  useUsageObservation(observeUsage)

  const handleSetEnabled = (enabled: boolean): void => {
    recordFeatureInteraction('usage-tracking')
    void setUsageEnabled(enabled)
  }

  const title = t('usage.measured.title', '{{provider}} Usage Tracking', { provider })
  const enableLabel = t('usage.measured.enableLabel', 'Enable {{provider}} usage analytics', {
    provider
  })

  if (!scanState?.enabled) {
    return (
      <UsageTrackingPaneShell
        enabled={false}
        failure={failureMessage}
        stateKnown={scanState !== null}
        retry={{ label: t('usage.failure.retry', 'Refresh'), onRefresh: refreshUsage }}
        title={title}
        disabledDescription={t(
          'usage.antigravity.disabledDescription',
          'Reads Antigravity session databases stored locally on the selected host to show token, model, and session stats.'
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
        summaryCardCount={6}
        summaryGridClassName="md:grid-cols-3"
      />
    )
  }

  const coverage = scanState.coverage
  const incompleteReasoning = summary?.reasoningIncomplete
  const reasoningTokens = summary?.reasoningOutputTokens ?? 0
  const hasAnyData = summary?.hasAnyAntigravityData ?? scanState.hasAnyAntigravityData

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
          {coverage && <ScanCoverage {...coverage} />}
        </>
      }
      isRefreshing={scanState.isScanning}
      hasData={hasAnyData}
      enableLabel={enableLabel}
      optionsLabel={t('usage.measured.optionsLabel', '{{provider}} usage options', { provider })}
      filtersLabel={t('auto.components.stats.OpenCodeUsagePane.01583b30aa', 'Filters')}
      refreshAriaLabel={t('usage.measured.refreshAriaLabel', 'Refresh {{provider}} usage', {
        provider
      })}
      refreshLabel={t('auto.components.stats.OpenCodeUsagePane.603cd138dc', 'Refresh')}
      filterSections={[
        <UsageFilterRadioGroup
          key="scope"
          label={t('auto.components.stats.OpenCodeUsagePane.40d283c837', 'Scope')}
          value={scope}
          options={scopeOptions}
          onValueChange={(value) => void setUsageScope(value)}
        />,
        <UsageFilterRadioGroup
          key="range"
          label={t('auto.components.stats.OpenCodeUsagePane.b5ed5c9fd0', 'Range')}
          value={range}
          options={RANGE_OPTIONS.map((value) => ({ value, label: RANGE_LABELS[value] }))}
          onValueChange={(value) => void setUsageRange(value)}
        />
      ]}
      selectionSummary={
        <>
          {scopeOptions.find((option) => option.value === scope)?.label} • {RANGE_LABELS[range]}
        </>
      }
      emptyMessage={t(
        'usage.measured.emptyMessage',
        'No local {{provider}} usage found yet for this scope.',
        { provider }
      )}
      onEnabledChange={handleSetEnabled}
      onRefresh={() => void refreshUsage()}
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
            value={formatReasoningTokens(reasoningTokens, !!incompleteReasoning, t, intlLocale)}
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
        </div>
        <p className="px-1 text-xs text-muted-foreground">
          {incompleteReasoning && (
            <span className="block">
              {t(
                'usage.antigravity.reasoningIncomplete',
                'Some events did not report reasoning tokens. Only reported counts are shown.'
              )}
            </span>
          )}
          {t('usage.measured.noCostNote', 'This view shows token usage without a cost estimate.')}
        </p>

        <AntigravityUsageDetails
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
