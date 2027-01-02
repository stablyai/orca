import { useMemo } from 'react'
import { usageFailureMessage } from './usage-failure-message'
import { useUsageObservation } from '../../store/slices/usage/use-usage-observation'
import {
  Activity,
  Coins,
  DatabaseZap,
  FolderKanban,
  Gauge,
  Sparkles,
  Waypoints
} from 'lucide-react'
import type {
  ClaudeUsageRange,
  ClaudeUsageScope
} from '../../../../shared/agent-usage/analytics/claude-usage-types'
import {
  normalizeCustomModelPricingEntries,
  resolveClaudeUsageCosts
} from '#shared/agent-usage/pricing/custom-model-pricing'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { ClaudeUsageDetails } from './ClaudeUsageDetails'
import { ClaudeUsageLoadingState } from './ClaudeUsageLoadingState'
import type { ModelPricingDraftRequest } from './ModelPricingDialog'
import { ShareUsageButton } from './ShareUsageButton'
import { StatCard } from './StatCard'
import { UsageFilterRadioGroup, UsageTrackingPaneShell } from './UsageTrackingPaneShell'
import { formatCost, formatTokens, formatUpdatedAt } from './usage-formatters'
import { unpricedCostLabel } from './unpriced-cost-label'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

const RANGE_OPTIONS: ClaudeUsageRange[] = ['7d', '30d', '90d', 'all']
const SCOPE_OPTIONS: { value: ClaudeUsageScope; label: string }[] = [
  {
    value: 'orca',
    get label() {
      return translate('auto.components.stats.ClaudeUsagePane.4f8368c272', 'Orca worktrees only')
    }
  },
  {
    value: 'all',
    get label() {
      return translate('auto.components.stats.ClaudeUsagePane.5ce4842c2c', 'All local Claude usage')
    }
  }
]
const RANGE_LABELS: Record<ClaudeUsageRange, string> = {
  get '7d'() {
    return translate('auto.components.stats.ClaudeUsagePane.rangeLast7Days', 'Last 7 days')
  },
  get '30d'() {
    return translate('auto.components.stats.ClaudeUsagePane.rangeLast30Days', 'Last 30 days')
  },
  get '90d'() {
    return translate('auto.components.stats.ClaudeUsagePane.rangeLast90Days', 'Last 90 days')
  },
  get all() {
    return translate('auto.components.stats.ClaudeUsagePane.rangeAllTime', 'All time')
  }
}

export function ClaudeUsagePane({
  onConfigureModelPricing
}: {
  onConfigureModelPricing?: (draft: ModelPricingDraftRequest) => void
} = {}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const scanState = useAppStoreKey('claudeUsageScanState')
  const failure = useAppStoreKey('claudeUsageFailure')
  const failureMessage = usageFailureMessage(failure, t)
  const rawSummary = useAppStoreKey('claudeUsageSummary')
  const daily = useAppStoreKey('claudeUsageDaily')
  const rawModelBreakdown = useAppStoreKey('claudeUsageModelBreakdown')
  const rawCustomModelPricing = useAppStoreKey(
    'settings',
    (settings) => settings?.customModelPricing
  )
  const { summary, modelBreakdown } = useMemo(
    () =>
      resolveClaudeUsageCosts(
        rawSummary,
        rawModelBreakdown,
        normalizeCustomModelPricingEntries(rawCustomModelPricing)
      ),
    [rawCustomModelPricing, rawModelBreakdown, rawSummary]
  )
  const projectBreakdown = useAppStoreKey('claudeUsageProjectBreakdown')
  const recentSessions = useAppStoreKey('claudeUsageRecentSessions')
  const scope = useAppStoreKey('claudeUsageScope')
  const range = useAppStoreKey('claudeUsageRange')
  const observeClaudeUsage = appStoreActions.observeClaudeUsage
  const setClaudeUsageEnabled = appStoreActions.setClaudeUsageEnabled
  const refreshClaudeUsage = appStoreActions.refreshClaudeUsage
  const setClaudeUsageScope = appStoreActions.setClaudeUsageScope
  const setClaudeUsageRange = appStoreActions.setClaudeUsageRange
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction

  useUsageObservation(observeClaudeUsage)

  const handleSetEnabled = (enabled: boolean): void => {
    recordFeatureInteraction('usage-tracking')
    void setClaudeUsageEnabled(enabled)
  }

  const title = t('auto.components.stats.ClaudeUsagePane.6afacbee37', 'Claude Usage Tracking')
  const enableLabel = t(
    'auto.components.stats.ClaudeUsagePane.424cd50412',
    'Enable Claude usage analytics'
  )

  if (!scanState?.enabled) {
    return (
      <UsageTrackingPaneShell
        enabled={false}
        failure={failureMessage}
        stateKnown={scanState !== null}
        retry={{ label: t('usage.failure.retry', 'Refresh'), onRefresh: refreshClaudeUsage }}
        title={title}
        disabledDescription={t(
          'auto.components.stats.ClaudeUsagePane.0cb1a36d7d',
          'Reads local Claude usage logs to show token, model, and session stats.'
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
    return <ClaudeUsageLoadingState />
  }

  const hasAnyData = summary?.hasAnyClaudeData ?? scanState.hasAnyClaudeData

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
                'auto.components.stats.ClaudeUsagePane.2d41fd45c6',
                ' • Last scan error: {{value0}}',
                { value0: scanState.lastScanError }
              )
            : ''}
        </>
      }
      isRefreshing={scanState.isScanning}
      hasData={hasAnyData}
      enableLabel={enableLabel}
      optionsLabel={t('auto.components.stats.ClaudeUsagePane.e9bf9fce0e', 'Claude usage options')}
      filtersLabel={t('auto.components.stats.ClaudeUsagePane.dd29209b21', 'Filters')}
      refreshAriaLabel={t(
        'auto.components.stats.ClaudeUsagePane.c5b9b344d0',
        'Refresh Claude usage'
      )}
      refreshLabel={t('auto.components.stats.ClaudeUsagePane.8d18bbb771', 'Refresh')}
      filterSections={[
        <UsageFilterRadioGroup
          key="scope"
          label={t('auto.components.stats.ClaudeUsagePane.f61cffb9c8', 'Scope')}
          value={scope}
          options={SCOPE_OPTIONS}
          onValueChange={(value) => void setClaudeUsageScope(value)}
        />,
        <UsageFilterRadioGroup
          key="range"
          label={t('auto.components.stats.ClaudeUsagePane.505be9aac4', 'Range')}
          value={range}
          options={RANGE_OPTIONS.map((value) => ({ value, label: RANGE_LABELS[value] }))}
          onValueChange={(value) => void setClaudeUsageRange(value)}
        />
      ]}
      selectionSummary={
        <>
          {SCOPE_OPTIONS.find((option) => option.value === scope)?.label} • {RANGE_LABELS[range]}
        </>
      }
      emptyMessage={t(
        'auto.components.stats.ClaudeUsagePane.7dde9331fd',
        'No local Claude usage found yet for this scope.'
      )}
      onEnabledChange={handleSetEnabled}
      onRefresh={() => void refreshClaudeUsage()}
      headerAction={
        summary && daily.length > 0 ? (
          <ShareUsageButton provider="claude" summary={summary} daily={daily} range={range} />
        ) : undefined
      }
    >
      <>
        <div className="grid gap-3 @md:grid-cols-2 @4xl:grid-cols-4">
          <StatCard
            label={t('auto.components.stats.ClaudeUsagePane.ea71fae8fc', 'Input tokens')}
            value={formatTokens(summary?.inputTokens ?? 0, intlLocale)}
            icon={<Sparkles className="size-4" />}
          />
          <StatCard
            label={t('auto.components.stats.ClaudeUsagePane.2b8a2f14aa', 'Output tokens')}
            value={formatTokens(summary?.outputTokens ?? 0, intlLocale)}
            icon={<Activity className="size-4" />}
          />
          <StatCard
            label={t('auto.components.stats.ClaudeUsagePane.268cf0af51', 'Cache read')}
            value={formatTokens(summary?.cacheReadTokens ?? 0, intlLocale)}
            icon={<DatabaseZap className="size-4" />}
          />
          <StatCard
            label={t('auto.components.stats.ClaudeUsagePane.b786fb4a70', 'Cache write')}
            value={formatTokens(summary?.cacheWriteTokens ?? 0, intlLocale)}
            icon={<Waypoints className="size-4" />}
          />
          <StatCard
            label={t('auto.components.stats.ClaudeUsagePane.1634c4f404', 'Cache reuse rate')}
            value={
              summary?.cacheReuseRate !== null && summary?.cacheReuseRate !== undefined
                ? `${Math.round(summary.cacheReuseRate * 100)}%`
                : 'n/a'
            }
            icon={<Gauge className="size-4" />}
          />
          <StatCard
            label={t('auto.components.stats.ClaudeUsagePane.8cc23be4a3', 'Zero-cache-read turns')}
            value={
              summary && summary.turns > 0
                ? `${Math.round((summary.zeroCacheReadTurns / summary.turns) * 100)}%`
                : 'n/a'
            }
            icon={<DatabaseZap className="size-4" />}
          />
          <StatCard
            label={t('auto.components.stats.ClaudeUsagePane.0f3e696ca9', 'Sessions / Turns')}
            value={`${(summary?.sessions ?? 0).toLocaleString(intlLocale)} / ${(summary?.turns ?? 0).toLocaleString(intlLocale)}`}
            icon={<FolderKanban className="size-4" />}
          />
          <StatCard
            label={unpricedCostLabel(
              t('auto.components.stats.ClaudeUsagePane.b26d4ddb58', 'Est. API-equivalent cost'),
              summary,
              t
            )}
            value={formatCost(summary?.estimatedCostUsd ?? null, intlLocale)}
            icon={<Coins className="size-4" />}
          />
        </div>
        <p className="px-1 text-xs text-muted-foreground">
          {t(
            'auto.components.stats.ClaudeUsagePane.51ae85fa00',
            'Cache reuse rate is calculated as cache read tokens / (input tokens + cache read tokens).'
          )}
        </p>

        <ClaudeUsageDetails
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
