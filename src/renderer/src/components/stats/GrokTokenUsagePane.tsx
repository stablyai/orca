import { Activity, Brain, DatabaseZap, FolderKanban, Sigma, Sparkles } from 'lucide-react'
import type { GrokUsageRange, GrokUsageScope } from '#shared/agent-usage/analytics/grok-usage-types'
import { ClaudeUsageLoadingState } from '@/components/stats/ClaudeUsageLoadingState'
import { GrokTokenUsageDetails } from '@/components/stats/GrokTokenUsageDetails'
import { StatCard } from '@/components/stats/StatCard'
import {
  UsageFilterRadioGroup,
  UsageTrackingPaneShell
} from '@/components/stats/UsageTrackingPaneShell'
import { usageFailureMessage } from '@/components/stats/usage-failure-message'
import { formatTokens, formatUpdatedAt } from '@/components/stats/usage-formatters'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useUsageObservation } from '@/store/slices/usage/use-usage-observation'
import { useAppStoreKey } from '@/store/use-app-store-keys'

export function GrokTokenUsagePane(): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const scanState = useAppStoreKey('grokUsageScanState')
  const failure = useAppStoreKey('grokUsageFailure')
  const summary = useAppStoreKey('grokUsageSummary')
  const scope = useAppStoreKey('grokUsageScope')
  const range = useAppStoreKey('grokUsageRange')
  const refresh = appStoreActions.refreshGrokUsage
  const setEnabled = (enabled: boolean): void => {
    appStoreActions.recordFeatureInteraction('usage-tracking')
    void appStoreActions.setGrokUsageEnabled(enabled)
  }
  useUsageObservation(appStoreActions.observeGrokUsage)

  const failureMessage = usageFailureMessage(failure, t)
  const title = t('auto.components.stats.GrokTokenUsagePane.title', 'Grok Build token usage')
  const enableLabel = t(
    'auto.components.stats.usage.overview.sections.trackProvider',
    'Track {{provider}} token usage',
    {
      provider: t('agentCliUpdate.grokProduct', 'Grok Build')
    }
  )
  if (
    !failureMessage &&
    !scanState?.lastScanError &&
    (!scanState ||
      (scanState.enabled &&
        !summary &&
        (scanState.isScanning || scanState.lastScanCompletedAt === null)))
  ) {
    return (
      <ClaudeUsageLoadingState
        title={title}
        summaryCardCount={6}
        summaryGridClassName="md:grid-cols-3"
      />
    )
  }

  if (!scanState?.enabled) {
    return (
      <UsageTrackingPaneShell
        enabled={false}
        failure={failureMessage}
        stateKnown={scanState !== null}
        retry={{ label: t('usage.failure.retry', 'Refresh'), onRefresh: refresh }}
        title={title}
        disabledDescription={t(
          'auto.components.stats.GrokTokenUsagePane.disabledDescription',
          'Read Grok Build session logs on the selected host to track tokens by day, model and project.'
        )}
        enableLabel={enableLabel}
        onEnabledChange={setEnabled}
      />
    )
  }

  const scopes: { value: GrokUsageScope; label: string }[] = [
    {
      value: 'orca',
      label: t('auto.components.stats.OpenCodeUsagePane.e04c58327c', 'Orca worktrees only')
    },
    {
      value: 'all',
      label: t(
        'auto.components.stats.GrokTokenUsagePane.scopeAll',
        'All Grok Build sessions on this host'
      )
    }
  ]
  const ranges: { value: GrokUsageRange; label: string }[] = [
    {
      value: '7d',
      label: t('auto.components.stats.OpenCodeUsagePane.rangeLast7Days', 'Last 7 days')
    },
    {
      value: '30d',
      label: t('auto.components.stats.OpenCodeUsagePane.rangeLast30Days', 'Last 30 days')
    },
    {
      value: '90d',
      label: t('auto.components.stats.OpenCodeUsagePane.rangeLast90Days', 'Last 90 days')
    },
    { value: 'all', label: t('auto.components.stats.OpenCodeUsagePane.rangeAllTime', 'All time') }
  ]
  const tokens = (value: number | undefined): string =>
    value === undefined ? '—' : formatTokens(value, intlLocale)
  const hasBreakdown = summary && summary.inputTokens + summary.outputTokens > 0
  return (
    <UsageTrackingPaneShell
      enabled
      failure={failureMessage ?? scanState.lastScanError}
      title={title}
      status={formatUpdatedAt(scanState.lastScanCompletedAt, t, intlLocale)}
      isRefreshing={scanState.isScanning}
      hasData={summary?.hasAnyGrokData ?? false}
      enableLabel={enableLabel}
      optionsLabel={t(
        'auto.components.stats.GrokTokenUsagePane.optionsLabel',
        'Grok Build token filters'
      )}
      filtersLabel={t('auto.components.stats.OpenCodeUsagePane.01583b30aa', 'Filters')}
      refreshAriaLabel={t(
        'auto.components.stats.GrokTokenUsagePane.refreshAriaLabel',
        'Refresh Grok Build token usage'
      )}
      refreshLabel={t('auto.components.stats.OpenCodeUsagePane.603cd138dc', 'Refresh')}
      filterSections={[
        <UsageFilterRadioGroup
          key="scope"
          label={t('auto.components.stats.OpenCodeUsagePane.40d283c837', 'Scope')}
          value={scope}
          options={scopes}
          onValueChange={appStoreActions.setGrokUsageScope}
        />,
        <UsageFilterRadioGroup
          key="range"
          label={t('auto.components.stats.OpenCodeUsagePane.b5ed5c9fd0', 'Range')}
          value={range}
          options={ranges}
          onValueChange={appStoreActions.setGrokUsageRange}
        />
      ]}
      selectionSummary={
        <>
          {scopes.find((option) => option.value === (summary?.scope ?? scope))?.label} •{' '}
          {ranges.find((option) => option.value === (summary?.range ?? range))?.label}
        </>
      }
      emptyMessage={t(
        'auto.components.stats.GrokTokenUsagePane.emptyMessage',
        'No Grok Build token usage found for this scope and range.'
      )}
      onEnabledChange={setEnabled}
      onRefresh={refresh}
    >
      <div className="grid gap-3 @md:grid-cols-3">
        <StatCard
          label={t('auto.components.stats.UsageOverviewPane.3887b94ce5', 'Total tokens')}
          value={tokens(summary?.totalTokens)}
          icon={<Sigma className="size-4" />}
        />
        <StatCard
          label={t('auto.components.stats.OpenCodeUsagePane.d637a892ed', 'Input tokens')}
          value={hasBreakdown ? tokens(summary.inputTokens) : '—'}
          icon={<Sparkles className="size-4" />}
        />
        <StatCard
          label={t('auto.components.stats.OpenCodeUsagePane.7aa4d8ce35', 'Output tokens')}
          value={hasBreakdown ? tokens(summary.outputTokens) : '—'}
          icon={<Activity className="size-4" />}
        />
        <StatCard
          label={t('auto.components.stats.ClaudeUsagePane.0f3e696ca9', 'Sessions / Turns')}
          value={
            summary
              ? `${summary.sessions.toLocaleString(intlLocale)} / ${summary.events.toLocaleString(intlLocale)}`
              : '—'
          }
          icon={<FolderKanban className="size-4" />}
        />
        <StatCard
          label={t('auto.components.stats.GrokTokenUsagePane.cache', 'Cache read / write')}
          value={
            hasBreakdown
              ? `${tokens(summary.cachedInputTokens)} / ${tokens(summary.cacheCreationTokens)}`
              : '—'
          }
          icon={<DatabaseZap className="size-4" />}
        />
        <StatCard
          label={t('auto.components.stats.OpenCodeUsagePane.5a65d68b77', 'Reasoning output')}
          value={hasBreakdown ? tokens(summary.reasoningOutputTokens) : '—'}
          icon={<Brain className="size-4" />}
        />
      </div>
      <p className="px-1 text-xs text-muted-foreground">
        {t(
          'auto.components.stats.GrokTokenUsagePane.note',
          'Input includes cache reads and writes. Output includes reasoning. Cost estimates are unavailable.'
        )}
      </p>
      {summary && <GrokTokenUsageDetails summary={summary} />}
    </UsageTrackingPaneShell>
  )
}
