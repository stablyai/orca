import { usageFailureMessage } from '@/components/stats/usage-failure-message'
import { useUsageObservation } from '@/store/slices/usage/use-usage-observation'
import { Activity, Database, DatabaseZap, FolderKanban, Sigma, Sparkles } from 'lucide-react'
import type { DshUsageRange, DshUsageScope } from '#shared/agent-usage/analytics/dsh-usage-types'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { ClaudeUsageLoadingState } from '@/components/stats/ClaudeUsageLoadingState'
import { DshUsageDetails } from '@/components/stats/DshUsageDetails'
import { StatCard } from '@/components/stats/StatCard'
import {
  UsageFilterRadioGroup,
  UsageTrackingPaneShell
} from '@/components/stats/UsageTrackingPaneShell'
import { formatTokens, formatUpdatedAt } from '@/components/stats/usage-formatters'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

// Why: generic labels reuse the OpenCode pane's keys so both panes share one translation.
const RANGE_OPTIONS: DshUsageRange[] = ['7d', '30d', '90d', 'all']
const SCOPE_OPTIONS: { value: DshUsageScope; label: string }[] = [
  {
    value: 'orca',
    get label() {
      return translate('auto.components.stats.OpenCodeUsagePane.e04c58327c', 'Orca worktrees only')
    }
  },
  {
    value: 'all',
    get label() {
      return translate('stats.dsh.scopeAll', 'All local DeepSeek Harness usage')
    }
  }
]
const RANGE_LABELS: Record<DshUsageRange, string> = {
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

export function DshUsagePane(): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const scanState = useAppStoreKey('dshUsageScanState')
  const failure = useAppStoreKey('dshUsageFailure')
  const failureMessage = usageFailureMessage(failure, t)
  const summary = useAppStoreKey('dshUsageSummary')
  const daily = useAppStoreKey('dshUsageDaily')
  const modelBreakdown = useAppStoreKey('dshUsageModelBreakdown')
  const projectBreakdown = useAppStoreKey('dshUsageProjectBreakdown')
  const recentSessions = useAppStoreKey('dshUsageRecentSessions')
  const scope = useAppStoreKey('dshUsageScope')
  const range = useAppStoreKey('dshUsageRange')
  const observeDshUsage = appStoreActions.observeDshUsage
  const setDshUsageEnabled = appStoreActions.setDshUsageEnabled
  const refreshDshUsage = appStoreActions.refreshDshUsage
  const setDshUsageScope = appStoreActions.setDshUsageScope
  const setDshUsageRange = appStoreActions.setDshUsageRange
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction

  useUsageObservation(observeDshUsage)

  const handleSetEnabled = (enabled: boolean): void => {
    recordFeatureInteraction('usage-tracking')
    void setDshUsageEnabled(enabled)
  }

  const title = t('stats.dsh.title', 'DeepSeek Harness usage tracking')
  const enableLabel = t('stats.dsh.enableLabel', 'Enable DeepSeek Harness usage analytics')

  if (!scanState?.enabled) {
    return (
      <UsageTrackingPaneShell
        enabled={false}
        failure={failureMessage}
        stateKnown={scanState !== null}
        retry={{ label: t('usage.failure.retry', 'Refresh'), onRefresh: refreshDshUsage }}
        title={title}
        disabledDescription={t(
          'stats.dsh.disabledDescription',
          'Reads local DeepSeek Harness session logs to show token, model, and session stats.'
        )}
        enableLabel={enableLabel}
        onEnabledChange={handleSetEnabled}
      />
    )
  }

  if (
    !failureMessage &&
    !scanState.lastScanError &&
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

  const hasAnyData = summary?.hasAnyDshData ?? scanState.hasAnyDshData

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
      optionsLabel={t('stats.dsh.optionsLabel', 'DeepSeek Harness usage options')}
      filtersLabel={t('auto.components.stats.OpenCodeUsagePane.01583b30aa', 'Filters')}
      refreshAriaLabel={t('stats.dsh.refreshAriaLabel', 'Refresh DeepSeek Harness usage')}
      refreshLabel={t('auto.components.stats.OpenCodeUsagePane.603cd138dc', 'Refresh')}
      filterSections={[
        <UsageFilterRadioGroup
          key="scope"
          label={t('auto.components.stats.OpenCodeUsagePane.40d283c837', 'Scope')}
          value={scope}
          options={SCOPE_OPTIONS}
          onValueChange={(value) => void setDshUsageScope(value)}
        />,
        <UsageFilterRadioGroup
          key="range"
          label={t('auto.components.stats.OpenCodeUsagePane.b5ed5c9fd0', 'Range')}
          value={range}
          options={RANGE_OPTIONS.map((value) => ({ value, label: RANGE_LABELS[value] }))}
          onValueChange={(value) => void setDshUsageRange(value)}
        />
      ]}
      selectionSummary={
        <>
          {SCOPE_OPTIONS.find((option) => option.value === (summary?.scope ?? scope))?.label} •{' '}
          {RANGE_LABELS[summary?.range ?? range]}
          {daily.length > 0 && (
            <>
              {' '}
              •{' '}
              {t('stats.dsh.activeDays', '{{count}} active days', {
                count: daily.length,
                defaultValue_one: '{{count}} active day'
              })}
            </>
          )}
        </>
      }
      emptyMessage={t(
        'stats.dsh.emptyMessage',
        'No local DeepSeek Harness usage found yet for this scope.'
      )}
      onEnabledChange={handleSetEnabled}
      onRefresh={() => void refreshDshUsage()}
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
            label={t('auto.components.stats.ClaudeUsageDailyChart.61c58f8976', 'Cache read')}
            value={formatTokens(summary?.cachedInputTokens ?? 0, intlLocale)}
            icon={<DatabaseZap className="size-4" />}
          />
          <StatCard
            label={t('auto.components.stats.ClaudeUsageDailyChart.2a6360c7cb', 'Cache write')}
            value={formatTokens(summary?.cacheCreationTokens ?? 0, intlLocale)}
            icon={<Database className="size-4" />}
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
          {t(
            'stats.dsh.noCostNote',
            'Input includes cache reads and writes. No cost estimate is available.'
          )}
        </p>

        <DshUsageDetails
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
