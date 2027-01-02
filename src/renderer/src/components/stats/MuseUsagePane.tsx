import { useMemo } from 'react'
import { usageFailureMessage } from './usage-failure-message'
import { useUsageObservation } from '../../store/slices/usage/use-usage-observation'
import { Activity, Brain, Coins, DatabaseZap, FolderKanban, Sigma, Sparkles } from 'lucide-react'
import type {
  MuseUsageRange,
  MuseUsageScope
} from '../../../../shared/agent-usage/analytics/muse-usage-types'
import {
  normalizeCustomModelPricingEntries,
  resolveMuseUsageCosts
} from '#shared/agent-usage/pricing/custom-model-pricing'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { ClaudeUsageLoadingState } from './ClaudeUsageLoadingState'
import type { ModelPricingDraftRequest } from './ModelPricingDialog'
import { MuseUsageDetails } from './MuseUsageDetails'
import { StatCard } from './StatCard'
import { UsageFilterRadioGroup, UsageTrackingPaneShell } from './UsageTrackingPaneShell'
import { formatCost, formatTokens, formatUpdatedAt } from './usage-formatters'
import { unpricedCostLabel } from './unpriced-cost-label'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

// Why: generic labels reuse the OpenCode pane's keys so both panes share one translation.
const RANGE_OPTIONS: MuseUsageRange[] = ['7d', '30d', '90d', 'all']
const SCOPE_OPTIONS: { value: MuseUsageScope; label: string }[] = [
  {
    value: 'orca',
    get label() {
      return translate('auto.components.stats.OpenCodeUsagePane.e04c58327c', 'Orca worktrees only')
    }
  },
  {
    value: 'all',
    get label() {
      return translate('auto.components.stats.MuseUsagePane.scopeAll', 'All local Muse usage')
    }
  }
]
const RANGE_LABELS: Record<MuseUsageRange, string> = {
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

export function MuseUsagePane({
  onConfigureModelPricing
}: {
  onConfigureModelPricing?: (draft: ModelPricingDraftRequest) => void
} = {}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const scanState = useAppStoreKey('museUsageScanState')
  const failure = useAppStoreKey('museUsageFailure')
  const failureMessage = usageFailureMessage(failure, t)
  const rawSummary = useAppStoreKey('museUsageSummary')
  const daily = useAppStoreKey('museUsageDaily')
  const rawModelBreakdown = useAppStoreKey('museUsageModelBreakdown')
  const rawCustomModelPricing = useAppStoreKey(
    'settings',
    (settings) => settings?.customModelPricing
  )
  const { summary, modelBreakdown, hasCustomPricing } = useMemo(
    () =>
      resolveMuseUsageCosts(
        rawSummary,
        rawModelBreakdown,
        normalizeCustomModelPricingEntries(rawCustomModelPricing)
      ),
    [rawCustomModelPricing, rawModelBreakdown, rawSummary]
  )
  const projectBreakdown = useAppStoreKey('museUsageProjectBreakdown')
  const recentSessions = useAppStoreKey('museUsageRecentSessions')
  const scope = useAppStoreKey('museUsageScope')
  const range = useAppStoreKey('museUsageRange')
  const observeMuseUsage = appStoreActions.observeMuseUsage
  const setMuseUsageEnabled = appStoreActions.setMuseUsageEnabled
  const refreshMuseUsage = appStoreActions.refreshMuseUsage
  const setMuseUsageScope = appStoreActions.setMuseUsageScope
  const setMuseUsageRange = appStoreActions.setMuseUsageRange
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction

  useUsageObservation(observeMuseUsage)

  const handleSetEnabled = (enabled: boolean): void => {
    recordFeatureInteraction('usage-tracking')
    void setMuseUsageEnabled(enabled)
  }

  const title = t('auto.components.stats.MuseUsagePane.title', 'Muse Usage Tracking')
  const enableLabel = t(
    'auto.components.stats.MuseUsagePane.enableLabel',
    'Enable Muse usage analytics'
  )

  if (!scanState?.enabled) {
    return (
      <UsageTrackingPaneShell
        enabled={false}
        failure={failureMessage}
        stateKnown={scanState !== null}
        retry={{ label: t('usage.failure.retry', 'Refresh'), onRefresh: refreshMuseUsage }}
        title={title}
        disabledDescription={t(
          'auto.components.stats.MuseUsagePane.disabledDescription',
          'Reads local Muse session logs to show token, model, and session stats.'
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

  const hasAnyData = summary?.hasAnyMuseData ?? scanState.hasAnyMuseData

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
      optionsLabel={t('auto.components.stats.MuseUsagePane.optionsLabel', 'Muse usage options')}
      filtersLabel={t('auto.components.stats.OpenCodeUsagePane.01583b30aa', 'Filters')}
      refreshAriaLabel={t(
        'auto.components.stats.MuseUsagePane.refreshAriaLabel',
        'Refresh Muse usage'
      )}
      refreshLabel={t('auto.components.stats.OpenCodeUsagePane.603cd138dc', 'Refresh')}
      filterSections={[
        <UsageFilterRadioGroup
          key="scope"
          label={t('auto.components.stats.OpenCodeUsagePane.40d283c837', 'Scope')}
          value={scope}
          options={SCOPE_OPTIONS}
          onValueChange={(value) => void setMuseUsageScope(value)}
        />,
        <UsageFilterRadioGroup
          key="range"
          label={t('auto.components.stats.OpenCodeUsagePane.b5ed5c9fd0', 'Range')}
          value={range}
          options={RANGE_OPTIONS.map((value) => ({ value, label: RANGE_LABELS[value] }))}
          onValueChange={(value) => void setMuseUsageRange(value)}
        />
      ]}
      selectionSummary={
        <>
          {SCOPE_OPTIONS.find((option) => option.value === scope)?.label} • {RANGE_LABELS[range]}
        </>
      }
      emptyMessage={t(
        'auto.components.stats.MuseUsagePane.emptyMessage',
        'No local Muse usage found yet for this scope.'
      )}
      onEnabledChange={handleSetEnabled}
      onRefresh={() => void refreshMuseUsage()}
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
          {hasCustomPricing ? (
            <StatCard
              label={unpricedCostLabel(
                t('auto.components.stats.ClaudeUsagePane.b26d4ddb58', 'Est. API-equivalent cost'),
                summary,
                t
              )}
              value={formatCost(summary?.estimatedCostUsd ?? null, intlLocale)}
              icon={<Coins className="size-4" />}
            />
          ) : (
            <StatCard
              label={t('auto.components.stats.UsageOverviewPane.3887b94ce5', 'Total tokens')}
              value={formatTokens(summary?.totalTokens ?? 0, intlLocale)}
              icon={<Sigma className="size-4" />}
            />
          )}
        </div>
        <p className="px-1 text-xs text-muted-foreground">
          {hasCustomPricing
            ? t(
                'stats.museUsage.customPricingNote',
                'Estimated costs for Muse use your configured per-model pricing rates.'
              )
            : t(
                'auto.components.stats.MuseUsagePane.noCostNote',
                'Muse session logs record tokens but not cost, so no cost estimate is shown.'
              )}
        </p>

        <MuseUsageDetails
          daily={daily}
          modelBreakdown={modelBreakdown}
          projectBreakdown={projectBreakdown}
          recentSessions={recentSessions}
          summary={summary}
          onConfigureModelPricing={onConfigureModelPricing}
        />
      </>
    </UsageTrackingPaneShell>
  )
}
