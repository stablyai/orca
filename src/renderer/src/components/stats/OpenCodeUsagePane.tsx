import { useMemo } from 'react'
import { usageFailureMessage } from './usage-failure-message'
import { useUsageObservation } from '../../store/slices/usage/use-usage-observation'
import { Activity, Brain, Coins, DatabaseZap, FolderKanban, Sparkles } from 'lucide-react'
import type {
  OpenCodeUsageRange,
  OpenCodeUsageScope
} from '#shared/agent-usage/analytics/opencode-usage-types'
import {
  normalizeCustomModelPricingEntries,
  resolveOpenCodeUsageCosts
} from '#shared/agent-usage/pricing/custom-model-pricing'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { ClaudeUsageLoadingState } from './ClaudeUsageLoadingState'
import type { ModelPricingDraftRequest } from './ModelPricingDialog'
import { OpenCodeUsageDetails } from './OpenCodeUsageDetails'
import { StatCard } from './StatCard'
import { UsageFilterRadioGroup, UsageTrackingPaneShell } from './UsageTrackingPaneShell'
import { formatCost, formatTokens, formatUpdatedAt } from './usage-formatters'
import { unpricedCostLabel } from './unpriced-cost-label'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

const RANGE_OPTIONS: OpenCodeUsageRange[] = ['7d', '30d', '90d', 'all']
const SCOPE_OPTIONS: { value: OpenCodeUsageScope; label: string }[] = [
  {
    value: 'orca',
    get label() {
      return translate('auto.components.stats.OpenCodeUsagePane.e04c58327c', 'Orca worktrees only')
    }
  },
  {
    value: 'all',
    get label() {
      return translate(
        'auto.components.stats.OpenCodeUsagePane.144a6050e9',
        'All local OpenCode usage'
      )
    }
  }
]
const RANGE_LABELS: Record<OpenCodeUsageRange, string> = {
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

export function OpenCodeUsagePane({
  onConfigureModelPricing
}: {
  onConfigureModelPricing?: (draft: ModelPricingDraftRequest) => void
} = {}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const scanState = useAppStoreKey('openCodeUsageScanState')
  const failure = useAppStoreKey('openCodeUsageFailure')
  const failureMessage = usageFailureMessage(failure, t)
  const rawSummary = useAppStoreKey('openCodeUsageSummary')
  const daily = useAppStoreKey('openCodeUsageDaily')
  const rawModelBreakdown = useAppStoreKey('openCodeUsageModelBreakdown')
  const rawCustomModelPricing = useAppStoreKey(
    'settings',
    (settings) => settings?.customModelPricing
  )
  const { summary, modelBreakdown, hasCustomPricing } = useMemo(
    () =>
      resolveOpenCodeUsageCosts(
        rawSummary,
        rawModelBreakdown,
        normalizeCustomModelPricingEntries(rawCustomModelPricing)
      ),
    [rawCustomModelPricing, rawModelBreakdown, rawSummary]
  )
  const projectBreakdown = useAppStoreKey('openCodeUsageProjectBreakdown')
  const recentSessions = useAppStoreKey('openCodeUsageRecentSessions')
  const scope = useAppStoreKey('openCodeUsageScope')
  const range = useAppStoreKey('openCodeUsageRange')
  const observeOpenCodeUsage = appStoreActions.observeOpenCodeUsage
  const setOpenCodeUsageEnabled = appStoreActions.setOpenCodeUsageEnabled
  const refreshOpenCodeUsage = appStoreActions.refreshOpenCodeUsage
  const setOpenCodeUsageScope = appStoreActions.setOpenCodeUsageScope
  const setOpenCodeUsageRange = appStoreActions.setOpenCodeUsageRange
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction

  useUsageObservation(observeOpenCodeUsage)

  const handleSetEnabled = (enabled: boolean): void => {
    recordFeatureInteraction('usage-tracking')
    void setOpenCodeUsageEnabled(enabled)
  }

  const title = t('auto.components.stats.OpenCodeUsagePane.bea80ceae0', 'OpenCode Usage Tracking')
  const enableLabel = t(
    'auto.components.stats.OpenCodeUsagePane.f04131b3be',
    'Enable OpenCode usage analytics'
  )

  if (!scanState?.enabled) {
    return (
      <UsageTrackingPaneShell
        enabled={false}
        failure={failureMessage}
        stateKnown={scanState !== null}
        retry={{ label: t('usage.failure.retry', 'Refresh'), onRefresh: refreshOpenCodeUsage }}
        title={title}
        disabledDescription={t(
          'auto.components.stats.OpenCodeUsagePane.b8b3522436',
          'Reads local OpenCode usage logs to show token, model, and session stats.'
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

  const hasAnyData = summary?.hasAnyOpenCodeData ?? scanState.hasAnyOpenCodeData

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
        'auto.components.stats.OpenCodeUsagePane.230d6de108',
        'OpenCode usage options'
      )}
      filtersLabel={t('auto.components.stats.OpenCodeUsagePane.01583b30aa', 'Filters')}
      refreshAriaLabel={t(
        'auto.components.stats.OpenCodeUsagePane.bed558df0b',
        'Refresh OpenCode usage'
      )}
      refreshLabel={t('auto.components.stats.OpenCodeUsagePane.603cd138dc', 'Refresh')}
      filterSections={[
        <UsageFilterRadioGroup
          key="scope"
          label={t('auto.components.stats.OpenCodeUsagePane.40d283c837', 'Scope')}
          value={scope}
          options={SCOPE_OPTIONS}
          onValueChange={(value) => void setOpenCodeUsageScope(value)}
        />,
        <UsageFilterRadioGroup
          key="range"
          label={t('auto.components.stats.OpenCodeUsagePane.b5ed5c9fd0', 'Range')}
          value={range}
          options={RANGE_OPTIONS.map((value) => ({ value, label: RANGE_LABELS[value] }))}
          onValueChange={(value) => void setOpenCodeUsageRange(value)}
        />
      ]}
      selectionSummary={
        <>
          {SCOPE_OPTIONS.find((option) => option.value === scope)?.label} • {RANGE_LABELS[range]}
        </>
      }
      emptyMessage={t(
        'auto.components.stats.OpenCodeUsagePane.bb6363e08c',
        'No local OpenCode usage found yet for this scope.'
      )}
      onEnabledChange={handleSetEnabled}
      onRefresh={() => void refreshOpenCodeUsage()}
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
            label={unpricedCostLabel(
              hasCustomPricing
                ? t('auto.components.stats.ClaudeUsagePane.b26d4ddb58', 'Est. API-equivalent cost')
                : t('auto.components.stats.OpenCodeUsagePane.15c34d4b08', 'Recorded cost'),
              summary,
              t
            )}
            value={formatCost(summary?.estimatedCostUsd ?? null, intlLocale)}
            icon={<Coins className="size-4" />}
          />
        </div>
        <p className="px-1 text-xs text-muted-foreground">
          {hasCustomPricing
            ? t(
                'stats.openCodeUsage.customPricingNote',
                'Custom model pricing overrides recorded OpenCode costs for matching models; other models use local OpenCode database costs when available.'
              )
            : t(
                'auto.components.stats.OpenCodeUsagePane.e5bb23d85e',
                'Cost comes from the local OpenCode database when the assistant message recorded one.'
              )}
        </p>

        <OpenCodeUsageDetails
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
