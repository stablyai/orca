import type { AntigravityUsageCoverage } from '../../../../shared/agent-usage/analytics/antigravity-usage-types'
import { usageFailureMessage } from './usage-failure-message'
import { useUsageObservation } from '../../store/slices/usage/use-usage-observation'
import { Activity, Brain, DatabaseZap, FolderKanban, Sigma, Sparkles } from 'lucide-react'
import type {
  TokenUsageRange,
  TokenUsageScope
} from '../../../../shared/agent-usage/analytics/token-usage-types'
import { useAppStore } from '../../store'
import { ClaudeUsageLoadingState } from './ClaudeUsageLoadingState'
import { TokenUsageDetails } from './TokenUsageDetails'
import { StatCard } from './StatCard'
import { UsageFilterRadioGroup, UsageTrackingPaneShell } from './UsageTrackingPaneShell'
import { formatTokens, formatUpdatedAt } from './usage-formatters'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

// Why: generic labels reuse the OpenCode pane's keys so both panes share one translation.
const RANGE_OPTIONS: TokenUsageRange[] = ['7d', '30d', '90d', 'all']
const RANGE_LABELS: Record<TokenUsageRange, string> = {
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

function ScanCoverage({ logSessions, conflicts, undated }: AntigravityUsageCoverage) {
  const t = useTranslate()
  const locale = useIntlLocale()
  if (!logSessions && !conflicts && !undated) {
    return null
  }
  const details = [
    t('usage.antigravity.beforeFilters', 'Before filters'),
    logSessions > 0 &&
      t('usage.antigravity.logs', 'Sessions counted from logs ({{value}})', {
        value: logSessions.toLocaleString(locale)
      }),
    conflicts > 0 &&
      t(
        'usage.antigravity.conflicts',
        'Sessions with conflicting counts ({{value}}), confirmed usage only',
        {
          value: conflicts.toLocaleString(locale)
        }
      ),
    undated > 0 &&
      t('usage.antigravity.undated', 'Undated events excluded ({{value}})', {
        value: undated.toLocaleString(locale)
      })
  ]
  return <span className="mt-1 block">{details.filter(Boolean).join(' • ')}</span>
}

export function TokenUsagePane({
  provider
}: {
  provider: 'Muse' | 'Antigravity'
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const prefix = provider === 'Muse' ? 'muse' : 'antigravity'
  const scopeOptions: { value: TokenUsageScope; label: string }[] = [
    {
      value: 'orca',
      label: t('auto.components.stats.OpenCodeUsagePane.e04c58327c', 'Orca worktrees only')
    },
    {
      value: 'all',
      label: t('usage.measured.scopeAll', 'All local {{provider}} usage', { provider })
    }
  ]
  const scanState = useAppStore((state) => state[`${prefix}UsageScanState`])
  const failure = useAppStore((state) => state[`${prefix}UsageFailure`])
  const failureMessage = usageFailureMessage(failure, t)
  const summary = useAppStore((state) => state[`${prefix}UsageSummary`])
  const daily = useAppStore((state) => state[`${prefix}UsageDaily`])
  const modelBreakdown = useAppStore((state) => state[`${prefix}UsageModelBreakdown`])
  const projectBreakdown = useAppStore((state) => state[`${prefix}UsageProjectBreakdown`])
  const recentSessions = useAppStore((state) => state[`${prefix}UsageRecentSessions`])
  const scope = useAppStore((state) => state[`${prefix}UsageScope`])
  const range = useAppStore((state) => state[`${prefix}UsageRange`])
  const supportUnknown = useAppStore((state) => state.statsHostUsageSupport === 'unknown')
  const observeUsage = appStoreActions[`observe${provider}Usage`]
  const setUsageEnabled = appStoreActions[`set${provider}UsageEnabled`]
  const refreshUsage = appStoreActions[`refresh${provider}Usage`]
  const setUsageScope = appStoreActions[`set${provider}UsageScope`]
  const setUsageRange = appStoreActions[`set${provider}UsageRange`]
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction

  useUsageObservation(observeUsage)

  const handleRefresh = (): void => {
    if (provider === 'Antigravity' && supportUnknown) {
      appStoreActions.renewStatsHostView((supportsAntigravity) => {
        if (supportsAntigravity) {
          void refreshUsage()
        }
      })
    } else {
      void refreshUsage()
    }
  }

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
        retry={{ label: t('usage.failure.retry', 'Refresh'), onRefresh: handleRefresh }}
        title={title}
        disabledDescription={t(
          'usage.measured.disabledDescription',
          'Reads local {{provider}} session logs to show token, model, and session stats.',
          { provider }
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

  const coverage = provider === 'Antigravity' && 'coverage' in scanState && scanState.coverage
  const incompleteReasoning =
    provider === 'Antigravity' &&
    summary &&
    'reasoningIncomplete' in summary &&
    summary.reasoningIncomplete
  const reasoningTokens = summary?.reasoningOutputTokens ?? 0
  const hasAnyData = summary
    ? summary.sessions > 0 || summary.events > 0
    : 'hasAnyMuseData' in scanState
      ? scanState.hasAnyMuseData
      : scanState.hasAnyAntigravityData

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
      onRefresh={handleRefresh}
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
            value={
              incompleteReasoning
                ? reasoningTokens > 0
                  ? `≥ ${reasoningTokens.toLocaleString(intlLocale)}`
                  : t('auto.components.stats.OpenCodeUsagePane.362231082f', 'Unknown')
                : formatTokens(reasoningTokens, intlLocale)
            }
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

        <TokenUsageDetails
          provider={provider}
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
