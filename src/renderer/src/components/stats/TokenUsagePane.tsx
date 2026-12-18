import { usageFailureMessage } from './usage-failure-message'
import { useUsageObservation } from '../../store/slices/usage/use-usage-observation'
import { Activity, Brain, DatabaseZap, FolderKanban, Sigma, Sparkles } from 'lucide-react'
import type {
  TokenUsageRange,
  TokenUsageScope
} from '../../../../shared/agent-usage/analytics/token-usage-types'
import { useAppStoreKey } from '@/store/use-app-store-keys'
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

export function TokenUsagePane({
  provider,
  agent
}: {
  provider: 'lumo' | 'muse'
  agent: string
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const scanState = useAppStoreKey(`${provider}UsageScanState`)
  const failure = useAppStoreKey(`${provider}UsageFailure`)
  const failureMessage = usageFailureMessage(failure, t)
  const summary = useAppStoreKey(`${provider}UsageSummary`)
  const daily = useAppStoreKey(`${provider}UsageDaily`)
  const modelBreakdown = useAppStoreKey(`${provider}UsageModelBreakdown`)
  const projectBreakdown = useAppStoreKey(`${provider}UsageProjectBreakdown`)
  const recentSessions = useAppStoreKey(`${provider}UsageRecentSessions`)
  const scope = useAppStoreKey(`${provider}UsageScope`)
  const range = useAppStoreKey(`${provider}UsageRange`)
  const name = provider === 'lumo' ? 'Lumo' : 'Muse'
  const refreshUsage = appStoreActions[`refresh${name}Usage`]

  useUsageObservation(appStoreActions[`observe${name}Usage`])

  const handleSetEnabled = (enabled: boolean): void => {
    appStoreActions.recordFeatureInteraction('usage-tracking')
    void appStoreActions[`set${name}UsageEnabled`](enabled)
  }

  const title = t('auto.components.stats.TokenUsagePane.title', '{{agent}} Usage Tracking', {
    agent
  })
  const enableLabel = t(
    'auto.components.stats.TokenUsagePane.enableLabel',
    'Enable {{agent}} usage analytics',
    { agent }
  )

  if (!scanState?.enabled) {
    return (
      <UsageTrackingPaneShell
        enabled={false}
        failure={failureMessage}
        stateKnown={scanState !== null}
        retry={{ label: t('usage.failure.retry', 'Refresh'), onRefresh: refreshUsage }}
        title={title}
        disabledDescription={t(
          'auto.components.stats.TokenUsagePane.disabledDescription',
          'Reads local {{agent}} session logs to show token, model, and session stats.',
          { agent }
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

  const data = summary ?? scanState
  const hasAnyData = 'hasAnyLumoData' in data ? data.hasAnyLumoData : data.hasAnyMuseData
  const scopeOptions: { value: TokenUsageScope; label: string }[] = [
    {
      value: 'orca',
      label: t('auto.components.stats.OpenCodeUsagePane.e04c58327c', 'Orca worktrees only')
    },
    {
      value: 'all',
      label: t('auto.components.stats.TokenUsagePane.scopeAll', 'All local {{agent}} usage', {
        agent
      })
    }
  ]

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
        'auto.components.stats.TokenUsagePane.optionsLabel',
        '{{agent}} usage options',
        { agent }
      )}
      filtersLabel={t('auto.components.stats.OpenCodeUsagePane.01583b30aa', 'Filters')}
      refreshAriaLabel={t(
        'auto.components.stats.TokenUsagePane.refreshAriaLabel',
        'Refresh {{agent}} usage',
        { agent }
      )}
      refreshLabel={t('auto.components.stats.OpenCodeUsagePane.603cd138dc', 'Refresh')}
      filterSections={[
        <UsageFilterRadioGroup
          key="scope"
          label={t('auto.components.stats.OpenCodeUsagePane.40d283c837', 'Scope')}
          value={scope}
          options={scopeOptions}
          onValueChange={(value) => void appStoreActions[`set${name}UsageScope`](value)}
        />,
        <UsageFilterRadioGroup
          key="range"
          label={t('auto.components.stats.OpenCodeUsagePane.b5ed5c9fd0', 'Range')}
          value={range}
          options={RANGE_OPTIONS.map((value) => ({ value, label: RANGE_LABELS[value] }))}
          onValueChange={(value) => void appStoreActions[`set${name}UsageRange`](value)}
        />
      ]}
      selectionSummary={
        <>
          {scopeOptions.find((option) => option.value === scope)?.label} • {RANGE_LABELS[range]}
        </>
      }
      emptyMessage={t(
        'auto.components.stats.TokenUsagePane.emptyMessage',
        'No local {{agent}} usage found yet for this scope.',
        { agent }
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
        </div>
        <p className="px-1 text-xs text-muted-foreground">
          {t(
            'auto.components.stats.TokenUsagePane.noCostNote',
            'Cost estimates are unavailable for {{agent}}.',
            { agent }
          )}
        </p>

        <TokenUsageDetails
          agent={agent}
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
