import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { usageFailureMessage } from './usage-failure-message'
import { useUsageObservation } from '../../store/slices/usage/use-usage-observation'
import { Activity, Coins } from 'lucide-react'
import type {
  KiroUsageRange,
  KiroUsageScope,
  KiroUsageRow
} from '#shared/agent-usage/analytics/kiro-usage-types'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { ClaudeUsageLoadingState } from './ClaudeUsageLoadingState'
import { StatCard } from './StatCard'
import { UsageFilterRadioGroup, UsageTrackingPaneShell } from './UsageTrackingPaneShell'
import { formatUpdatedAt } from './usage-formatters'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

const RANGE_OPTIONS: KiroUsageRange[] = ['7d', '30d', '90d', 'all']
const SCOPE_OPTIONS: { value: KiroUsageScope; label: string }[] = [
  {
    value: 'orca',
    get label() {
      return translate('auto.components.stats.OpenCodeUsagePane.e04c58327c', 'Orca worktrees only')
    }
  },
  {
    value: 'all',
    get label() {
      return translate('kiroUsage.scopeAll', 'All Kiro sessions')
    }
  }
]
const RANGE_LABELS: Record<KiroUsageRange, string> = {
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

export function KiroUsagePane(): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const scanState = useAppStoreKey('kiroUsageScanState')
  const failure = useAppStoreKey('kiroUsageFailure')
  const failureMessage = usageFailureMessage(failure, t)
  const summary = useAppStoreKey('kiroUsageSummary')
  const daily = useAppStoreKey('kiroUsageDaily')
  const modelBreakdown = useAppStoreKey('kiroUsageModelBreakdown')
  const projectBreakdown = useAppStoreKey('kiroUsageProjectBreakdown')

  const scope = useAppStoreKey('kiroUsageScope')
  const range = useAppStoreKey('kiroUsageRange')
  const observeKiroUsage = appStoreActions.observeKiroUsage
  const setKiroUsageEnabled = appStoreActions.setKiroUsageEnabled
  const refreshKiroUsage = appStoreActions.refreshKiroUsage
  const setKiroUsageScope = appStoreActions.setKiroUsageScope
  const setKiroUsageRange = appStoreActions.setKiroUsageRange
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction

  useUsageObservation(observeKiroUsage)

  const handleSetEnabled = (enabled: boolean): void => {
    recordFeatureInteraction('usage-tracking')
    void setKiroUsageEnabled(enabled)
  }

  const title = t('kiroUsage.title', 'Kiro usage')
  const enableLabel = t('kiroUsage.enableLabel', 'Enable Kiro usage analytics')

  if (!scanState?.enabled) {
    return (
      <UsageTrackingPaneShell
        enabled={false}
        failure={failureMessage}
        stateKnown={scanState !== null}
        retry={{ label: t('usage.failure.retry', 'Refresh'), onRefresh: refreshKiroUsage }}
        title={title}
        disabledDescription={t(
          'kiroUsage.disabledDescription',
          'Reads Kiro V3 logs on the selected computer to count sessions and credits.'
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
        summaryCardCount={2}
        summaryGridClassName="sm:grid-cols-2"
      />
    )
  }

  const hasAnyData = Boolean(summary?.sessions)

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
      optionsLabel={t('kiroUsage.optionsLabel', 'Kiro usage options')}
      filtersLabel={t('auto.components.stats.OpenCodeUsagePane.01583b30aa', 'Filters')}
      refreshAriaLabel={t('kiroUsage.refreshAriaLabel', 'Refresh Kiro usage')}
      refreshLabel={t('auto.components.stats.OpenCodeUsagePane.603cd138dc', 'Refresh')}
      filterSections={[
        <UsageFilterRadioGroup
          key="scope"
          label={t('auto.components.stats.OpenCodeUsagePane.40d283c837', 'Scope')}
          value={scope}
          options={SCOPE_OPTIONS}
          onValueChange={(value) => void setKiroUsageScope(value)}
        />,
        <UsageFilterRadioGroup
          key="range"
          label={t('auto.components.stats.OpenCodeUsagePane.b5ed5c9fd0', 'Range')}
          value={range}
          options={RANGE_OPTIONS.map((value) => ({ value, label: RANGE_LABELS[value] }))}
          onValueChange={(value) => void setKiroUsageRange(value)}
        />
      ]}
      selectionSummary={
        <>
          {SCOPE_OPTIONS.find((option) => option.value === scope)?.label} • {RANGE_LABELS[range]}
        </>
      }
      emptyMessage={t('kiroUsage.emptyMessage', 'No Kiro V3 turns found for this scope and range.')}
      onEnabledChange={handleSetEnabled}
      onRefresh={() => void refreshKiroUsage()}
    >
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <StatCard
            label={t('kiroUsage.credits', 'Credits')}
            value={formatCredits(summary?.credits, intlLocale)}
            icon={<Coins className="size-4" />}
          />
          <StatCard
            label={t('kiroUsage.sessions', 'Sessions')}
            value={summary?.sessions.toLocaleString(intlLocale) ?? '—'}
            icon={<Activity className="size-4" />}
          />
        </div>
        <p className="text-xs text-muted-foreground">
          {t(
            'kiroUsage.units',
            'Only recorded credits are included. Token counts and dollar costs are unavailable.'
          )}
        </p>
        <Breakdown label={t('kiroUsage.day', 'Day')} rows={daily.toReversed()} />
        <Breakdown label={t('kiroUsage.model', 'Model')} rows={modelBreakdown} />
        <Breakdown label={t('kiroUsage.project', 'Project')} rows={projectBreakdown} />
      </div>
    </UsageTrackingPaneShell>
  )
}

function formatCredits(value: number | null | undefined, locale: string) {
  return value == null
    ? '—'
    : value.toLocaleString(locale, {
        maximumFractionDigits: 4,
        ...(value > 0 && value < 0.0001 ? { maximumSignificantDigits: 3 } : {})
      })
}

function Breakdown({ label, rows }: { label: string; rows: KiroUsageRow[] }) {
  const t = useTranslate()
  const locale = useIntlLocale()
  return (
    <div className="scrollbar-sleek max-h-64 overflow-auto rounded-lg border border-border/60">
      <table className="w-full text-right text-xs tabular-nums">
        <thead className="sticky top-0 bg-card text-muted-foreground">
          <tr>
            <th className="px-3 py-2 text-left font-medium">{label}</th>
            <th className="px-3 py-2 font-medium">{t('kiroUsage.sessions', 'Sessions')}</th>
            <th className="px-3 py-2 font-medium">{t('kiroUsage.credits', 'Credits')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key} className="border-t border-border/50">
              <th scope="row" className="px-3 py-2 text-left font-normal wrap-anywhere">
                {row.label}
              </th>
              <td className="px-3 py-2">{row.sessions.toLocaleString(locale)}</td>
              <td className="px-3 py-2">{formatCredits(row.credits, locale)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function KiroOverviewTotals() {
  const t = useTranslate()
  const locale = useIntlLocale()
  const summary = useAppStoreKey('kiroUsageSummary')
  const days = useAppStoreKey('kiroUsageDaily', (rows) => rows.length)
  return (
    <div className="mt-4 grid gap-3 @md:grid-cols-2">
      <StatCard
        label={t('kiroUsage.creditTotal', 'Kiro credits')}
        value={formatCredits(summary?.credits, locale)}
        icon={<Coins className="size-4" />}
      />
      <StatCard
        label={t('kiroUsage.activeDays', 'Kiro active days')}
        value={summary ? days.toLocaleString(locale) : '—'}
        icon={<Activity className="size-4" />}
      />
    </div>
  )
}

export function KiroOverviewRow() {
  const t = useTranslate()
  const locale = useIntlLocale()
  const state = useAppStoreKey('kiroUsageScanState')
  const summary = useAppStoreKey('kiroUsageSummary')
  const failure = usageFailureMessage(useAppStoreKey('kiroUsageFailure'), t) ?? state?.lastScanError
  return (
    <div className="rounded-lg border border-border/60 bg-card/40 p-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <h5 className="text-sm font-semibold text-foreground">
            {t('kiroUsage.provider', 'Kiro')}
          </h5>
          <Badge variant={state?.enabled ? 'secondary' : 'outline'}>
            {!state
              ? '—'
              : !state.enabled
                ? t('auto.components.stats.usage.overview.sections.statusOff', 'Off')
                : state.isScanning
                  ? t('auto.components.stats.usage.overview.sections.statusScanning', 'Scanning')
                  : t('auto.components.stats.usage.overview.sections.statusEnabled', 'Enabled')}
          </Badge>
        </div>
        {!state?.enabled ? (
          <Button
            variant="outline"
            size="xs"
            disabled={!state}
            onClick={() => {
              appStoreActions.recordFeatureInteraction('usage-tracking')
              void appStoreActions.enableKiroUsage()
            }}
          >
            {t('auto.components.stats.usage.overview.sections.57d1448ef8', 'Enable')}
          </Button>
        ) : null}
      </div>
      {state?.enabled ? (
        <p className="mt-2 text-xs text-muted-foreground">
          {summary ? RANGE_LABELS[summary.range] : '—'} · {t('kiroUsage.sessions', 'Sessions')}{' '}
          {summary?.sessions.toLocaleString(locale) ?? '—'}
        </p>
      ) : null}
      {failure ? (
        <p role="alert" className="mt-2 text-xs text-destructive wrap-anywhere">
          {failure}
        </p>
      ) : null}
    </div>
  )
}
