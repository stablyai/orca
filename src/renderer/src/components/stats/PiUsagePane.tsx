import { usageFailureMessage } from './usage-failure-message'
import { useUsageObservation } from '../../store/slices/usage/use-usage-observation'
import { Activity, Brain, Coins, DatabaseZap, FolderKanban, Sigma, Sparkles } from 'lucide-react'
import type {
  PiUsageRange,
  PiUsageScope
} from '../../../../shared/agent-usage/analytics/pi-usage-types'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { ClaudeUsageLoadingState } from './ClaudeUsageLoadingState'
import { PiUsageDetails } from './PiUsageDetails'
import { StatCard } from './StatCard'
import { UsageFilterRadioGroup, UsageTrackingPaneShell } from './UsageTrackingPaneShell'
import { formatCost, formatTokens, formatUpdatedAt } from './usage-formatters'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

// Why: generic labels reuse the OpenCode pane's keys so both panes share one translation.
const RANGE_OPTIONS: PiUsageRange[] = ['7d', '30d', '90d', 'all']
const SCOPE_OPTIONS: { value: PiUsageScope; label: string }[] = [
  {
    value: 'orca',
    get label() {
      return translate('auto.components.stats.OpenCodeUsagePane.e04c58327c', 'Orca worktrees only')
    }
  },
  {
    value: 'all',
    get label() {
      return translate('auto.components.stats.PiUsagePane.scopeAll', 'All local Pi usage')
    }
  }
]
const RANGE_LABELS: Record<PiUsageRange, string> = {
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

export function PiUsagePane(): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const scanState = useAppStoreKey('piUsageScanState')
  const failure = useAppStoreKey('piUsageFailure')
  const failureMessage = usageFailureMessage(failure, t)
  const summary = useAppStoreKey('piUsageSummary')
  const daily = useAppStoreKey('piUsageDaily')
  const modelBreakdown = useAppStoreKey('piUsageModelBreakdown')
  const projectBreakdown = useAppStoreKey('piUsageProjectBreakdown')
  const recentSessions = useAppStoreKey('piUsageRecentSessions')
  const scope = useAppStoreKey('piUsageScope')
  const range = useAppStoreKey('piUsageRange')
  const observePiUsage = appStoreActions.observePiUsage
  const setPiUsageEnabled = appStoreActions.setPiUsageEnabled
  const refreshPiUsage = appStoreActions.refreshPiUsage
  const setPiUsageScope = appStoreActions.setPiUsageScope
  const setPiUsageRange = appStoreActions.setPiUsageRange
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction

  useUsageObservation(observePiUsage)

  const handleSetEnabled = (enabled: boolean): void => {
    recordFeatureInteraction('usage-tracking')
    void setPiUsageEnabled(enabled)
  }

  const title = t('auto.components.stats.PiUsagePane.title', 'Pi Usage Tracking')
  const enableLabel = t(
    'auto.components.stats.PiUsagePane.enableLabel',
    'Enable Pi usage analytics'
  )

  if (!scanState?.enabled) {
    return (
      <UsageTrackingPaneShell
        enabled={false}
        failure={failureMessage}
        stateKnown={scanState !== null}
        retry={{ label: t('usage.failure.retry', 'Refresh'), onRefresh: refreshPiUsage }}
        title={title}
        disabledDescription={t(
          'auto.components.stats.PiUsagePane.disabledDescription',
          'Reads local Pi session logs to show token, cost, model, and session stats.'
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

  const hasAnyData = summary?.hasAnyPiData ?? scanState.hasAnyPiData
  const unpricedEvents = summary?.unpricedEvents ?? 0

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
      optionsLabel={t('auto.components.stats.PiUsagePane.optionsLabel', 'Pi usage options')}
      filtersLabel={t('auto.components.stats.OpenCodeUsagePane.01583b30aa', 'Filters')}
      refreshAriaLabel={t(
        'auto.components.stats.PiUsagePane.refreshAriaLabel',
        'Refresh Pi usage'
      )}
      refreshLabel={t('auto.components.stats.OpenCodeUsagePane.603cd138dc', 'Refresh')}
      filterSections={[
        <UsageFilterRadioGroup
          key="scope"
          label={t('auto.components.stats.OpenCodeUsagePane.40d283c837', 'Scope')}
          value={scope}
          options={SCOPE_OPTIONS}
          onValueChange={(value) => void setPiUsageScope(value)}
        />,
        <UsageFilterRadioGroup
          key="range"
          label={t('auto.components.stats.OpenCodeUsagePane.b5ed5c9fd0', 'Range')}
          value={range}
          options={RANGE_OPTIONS.map((value) => ({ value, label: RANGE_LABELS[value] }))}
          onValueChange={(value) => void setPiUsageRange(value)}
        />
      ]}
      selectionSummary={
        <>
          {SCOPE_OPTIONS.find((option) => option.value === scope)?.label} • {RANGE_LABELS[range]}
        </>
      }
      emptyMessage={t(
        'auto.components.stats.PiUsagePane.emptyMessage',
        'No local Pi usage found yet for this scope.'
      )}
      onEnabledChange={handleSetEnabled}
      onRefresh={() => void refreshPiUsage()}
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
            label={t('auto.components.stats.PiUsagePane.costLabel', 'Estimated cost')}
            value={formatCost(summary?.estimatedCostUsd ?? null, intlLocale)}
            icon={<Coins className="size-4" />}
          />
        </div>
        <p className="px-1 text-xs text-muted-foreground">
          {unpricedEvents > 0
            ? t(
                'auto.components.stats.PiUsagePane.partlyUnpricedNote',
                'Pi priced most responses from its own model catalog, but {{count}} had no price, so the cost is a lower bound.',
                { count: unpricedEvents }
              )
            : t(
                'auto.components.stats.PiUsagePane.costNote',
                'Cost is the per-response price Pi recorded from its own model catalog, including cached reads and writes.'
              )}
        </p>

        <PiUsageDetails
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
