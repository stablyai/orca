import { usageFailureMessage } from './usage-failure-message'
import { useUsageObservation } from '../../store/slices/usage/use-usage-observation'
import { Activity, Brain, Coins, DatabaseZap, FolderKanban, Sparkles } from 'lucide-react'
import type {
  OmpUsageRange,
  OmpUsageScope
} from '../../../../shared/agent-usage/analytics/omp-usage-types'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { ClaudeUsageLoadingState } from './ClaudeUsageLoadingState'
import { OmpUsageDetails } from './OmpUsageDetails'
import { StatCard } from './StatCard'
import { UsageFilterRadioGroup, UsageTrackingPaneShell } from './UsageTrackingPaneShell'
import { formatCost, formatTokens, formatUpdatedAt } from './usage-formatters'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

const RANGE_OPTIONS: OmpUsageRange[] = ['7d', '30d', '90d', 'all']
const SCOPE_OPTIONS: { value: OmpUsageScope; label: string }[] = [
  {
    value: 'orca',
    get label() {
      return translate('auto.components.stats.OmpUsagePane.e04c58327c', 'Orca worktrees only')
    }
  },
  {
    value: 'all',
    get label() {
      return translate('auto.components.stats.OmpUsagePane.144a6050e9', 'All local OMP usage')
    }
  }
]
const RANGE_LABELS: Record<OmpUsageRange, string> = {
  get '7d'() {
    return translate('auto.components.stats.OmpUsagePane.rangeLast7Days', 'Last 7 days')
  },
  get '30d'() {
    return translate('auto.components.stats.OmpUsagePane.rangeLast30Days', 'Last 30 days')
  },
  get '90d'() {
    return translate('auto.components.stats.OmpUsagePane.rangeLast90Days', 'Last 90 days')
  },
  get all() {
    return translate('auto.components.stats.OmpUsagePane.rangeAllTime', 'All time')
  }
}

export function OmpUsagePane(): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const scanState = useAppStoreKey('ompUsageScanState')
  const failure = useAppStoreKey('ompUsageFailure')
  const failureMessage = usageFailureMessage(failure, t)
  const summary = useAppStoreKey('ompUsageSummary')
  const daily = useAppStoreKey('ompUsageDaily')
  const modelBreakdown = useAppStoreKey('ompUsageModelBreakdown')
  const projectBreakdown = useAppStoreKey('ompUsageProjectBreakdown')
  const recentSessions = useAppStoreKey('ompUsageRecentSessions')
  const scope = useAppStoreKey('ompUsageScope')
  const range = useAppStoreKey('ompUsageRange')
  const observeOmpUsage = appStoreActions.observeOmpUsage
  const setOmpUsageEnabled = appStoreActions.setOmpUsageEnabled
  const refreshOmpUsage = appStoreActions.refreshOmpUsage
  const setOmpUsageScope = appStoreActions.setOmpUsageScope
  const setOmpUsageRange = appStoreActions.setOmpUsageRange
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction

  useUsageObservation(observeOmpUsage)

  const handleSetEnabled = (enabled: boolean): void => {
    recordFeatureInteraction('usage-tracking')
    void setOmpUsageEnabled(enabled)
  }

  const title = t('auto.components.stats.OmpUsagePane.bea80ceae0', 'OMP Usage Tracking')
  const enableLabel = t(
    'auto.components.stats.OmpUsagePane.f04131b3be',
    'Enable OMP usage analytics'
  )

  if (!scanState?.enabled) {
    return (
      <UsageTrackingPaneShell
        enabled={false}
        failure={failureMessage}
        stateKnown={scanState !== null}
        retry={{ label: t('usage.failure.retry', 'Refresh'), onRefresh: refreshOmpUsage }}
        title={title}
        disabledDescription={t(
          'auto.components.stats.OmpUsagePane.b8b3522436',
          'Reads local OMP usage logs to show token, model, and session stats.'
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

  const hasAnyData = summary?.hasAnyOmpData ?? scanState.hasAnyOmpData

  return (
    <UsageTrackingPaneShell
      enabled
      failure={failureMessage}
      title={title}
      status={
        <>
          {formatUpdatedAt(scanState.lastScanCompletedAt, t, intlLocale)}
          {scanState.lastScanError
            ? t('auto.components.stats.OmpUsagePane.6cc7782458', ' • Last scan error: {{value0}}', {
                value0: scanState.lastScanError
              })
            : ''}
        </>
      }
      isRefreshing={scanState.isScanning}
      hasData={hasAnyData}
      enableLabel={enableLabel}
      optionsLabel={t('auto.components.stats.OmpUsagePane.230d6de108', 'OMP usage options')}
      filtersLabel={t('auto.components.stats.OmpUsagePane.01583b30aa', 'Filters')}
      refreshAriaLabel={t('auto.components.stats.OmpUsagePane.bed558df0b', 'Refresh OMP usage')}
      refreshLabel={t('auto.components.stats.OmpUsagePane.603cd138dc', 'Refresh')}
      filterSections={[
        <UsageFilterRadioGroup
          key="scope"
          label={t('auto.components.stats.OmpUsagePane.40d283c837', 'Scope')}
          value={scope}
          options={SCOPE_OPTIONS}
          onValueChange={(value) => void setOmpUsageScope(value)}
        />,
        <UsageFilterRadioGroup
          key="range"
          label={t('auto.components.stats.OmpUsagePane.b5ed5c9fd0', 'Range')}
          value={range}
          options={RANGE_OPTIONS.map((value) => ({ value, label: RANGE_LABELS[value] }))}
          onValueChange={(value) => void setOmpUsageRange(value)}
        />
      ]}
      selectionSummary={
        <>
          {SCOPE_OPTIONS.find((option) => option.value === scope)?.label} • {RANGE_LABELS[range]}
        </>
      }
      emptyMessage={t(
        'auto.components.stats.OmpUsagePane.bb6363e08c',
        'No local OMP usage found yet for this scope.'
      )}
      onEnabledChange={handleSetEnabled}
      onRefresh={() => void refreshOmpUsage()}
    >
      <>
        <div className="grid gap-3 md:grid-cols-3">
          <StatCard
            label={t('auto.components.stats.OmpUsagePane.d637a892ed', 'Input tokens')}
            value={formatTokens(summary?.inputTokens ?? 0, intlLocale)}
            icon={<Sparkles className="size-4" />}
          />
          <StatCard
            label={t('auto.components.stats.OmpUsagePane.7aa4d8ce35', 'Output tokens')}
            value={formatTokens(summary?.outputTokens ?? 0, intlLocale)}
            icon={<Activity className="size-4" />}
          />
          <StatCard
            label={t('auto.components.stats.OmpUsagePane.603504ee3b', 'Cached input')}
            value={formatTokens(summary?.cachedInputTokens ?? 0, intlLocale)}
            icon={<DatabaseZap className="size-4" />}
          />
          <StatCard
            label={t('auto.components.stats.OmpUsagePane.5a65d68b77', 'Reasoning output')}
            value={formatTokens(summary?.reasoningOutputTokens ?? 0, intlLocale)}
            icon={<Brain className="size-4" />}
          />
          <StatCard
            label={t('auto.components.stats.OmpUsagePane.7e9433469a', 'Sessions / Events')}
            value={`${(summary?.sessions ?? 0).toLocaleString(intlLocale)} / ${(summary?.events ?? 0).toLocaleString(intlLocale)}`}
            icon={<FolderKanban className="size-4" />}
          />
          <StatCard
            label={t('auto.components.stats.OmpUsagePane.15c34d4b08', 'Recorded cost')}
            value={formatCost(summary?.estimatedCostUsd ?? null)}
            icon={<Coins className="size-4" />}
          />
        </div>
        <p className="px-1 text-xs text-muted-foreground">
          {t(
            'auto.components.stats.OmpUsagePane.e5bb23d85e',
            'Cost comes from the local OMP session logs when the model call recorded one.'
          )}
        </p>

        <OmpUsageDetails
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
