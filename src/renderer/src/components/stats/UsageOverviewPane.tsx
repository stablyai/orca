import { usageFailureMessage } from './usage-failure-message'
import { useMemo, useState } from 'react'
import { CalendarDays, Coins, DatabaseZap, RefreshCw, Sparkles } from 'lucide-react'
import type { UsageHistoryProvider } from '../../../../shared/usage-history-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useAppStore } from '../../store'
import { Button } from '../ui/button'
import { StatCard } from './StatCard'
import { UsageHistoryFilters } from './UsageHistoryFilters'
import {
  UsageHistoryBreakdowns,
  UsageHistoryDailyChart,
  UsageHistorySessions
} from './UsageHistoryDetails'
import {
  filterUsageHistory,
  formatCacheReadShare,
  totalUsageHistory,
  type UsageHistorySelection
} from './usage-history-model'
import { formatUsageCost, formatUsageTokens } from './usage-overview-model'
import { useUsageHistory } from './use-usage-history'
import { usageHistoryAccountLabels } from './usage-history-accounts'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'

const PROVIDERS: readonly { value: UsageHistoryProvider; label: string }[] = [
  {
    value: 'claude',
    get label() {
      return getAgentLabel('claude')
    }
  },
  {
    value: 'codex',
    get label() {
      return getAgentLabel('codex')
    }
  },
  {
    value: 'opencode',
    get label() {
      return getAgentLabel('opencode')
    }
  },
  {
    value: 'muse',
    get label() {
      return getAgentLabel('muse')
    }
  }
]

export function UsageOverviewPane({
  target,
  ownerLabel,
  initialProvider = 'all'
}: {
  target?: RuntimeClientTarget
  ownerLabel?: string
  initialProvider?: UsageHistoryProvider | 'all'
} = {}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const { sources, accounts, isRefreshing, refresh, enable } = useUsageHistory(target)
  const recordFeatureInteraction = useAppStore((state) => state.recordFeatureInteraction)
  const [selection, setSelection] = useState<UsageHistorySelection>({
    range: '30d',
    scope: 'all',
    provider: initialProvider,
    account: null,
    model: null,
    project: null,
    day: null
  })
  const allRows = useMemo(
    () => sources.flatMap((source) => (source.enabled ? source.rows : [])),
    [sources]
  )
  const today = sources.find((source) => source.historyToday)?.historyToday
  const datedSelection = useMemo(() => ({ ...selection, today }), [selection, today])
  const rows = useMemo(() => filterUsageHistory(allRows, datedSelection), [allRows, datedSelection])
  const totals = useMemo(() => totalUsageHistory(rows), [rows])
  const accountLabels = usageHistoryAccountLabels(accounts)
  const unattributed = filterUsageHistory(allRows, { ...datedSelection, account: 'unknown' })
  const days = new Set(rows.map((row) => row.day))
  const hasRows = rows.length > 0
  const hasSupportedSource = sources.some((source) => source.status === 'ready')
  const activeSources = sources.filter(
    (source) => selection.provider === 'all' || source.provider === selection.provider
  )
  const hasCoverageGap = activeSources.some(
    (source) =>
      source.status !== 'ready' ||
      !source.enabled ||
      source.error ||
      source.failure ||
      source.needsRescan ||
      source.lastScanCompletedAt === null
  )
  return (
    <div className="@container space-y-4" data-testid="usage-overview-pane">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-foreground">
            {t('stats.usage.history.title', 'Historical usage')}
          </h3>
          <p className="text-xs text-muted-foreground">
            {t('stats.usage.history.owner', '{{host}} · Recorded agent logs', {
              host: ownerLabel ?? t('stats.usage.localHost', 'This device')
            })}
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void refresh()}
          disabled={isRefreshing}
          aria-busy={isRefreshing}
          aria-label={t('stats.usage.history.refresh', 'Refresh historical usage')}
        >
          <RefreshCw className={isRefreshing ? 'size-3.5 motion-safe:animate-spin' : 'size-3.5'} />
          {t('stats.usage.refresh', 'Refresh')}
        </Button>
      </div>
      {isRefreshing ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t(
            'stats.usage.history.refreshing',
            'Updating historical usage… Recorded totals stay visible while logs are scanned.'
          )}
        </p>
      ) : null}
      <UsageHistoryFilters
        allRows={allRows}
        selection={datedSelection}
        setSelection={setSelection}
        providers={PROVIDERS}
        accountLabels={accountLabels}
      />
      <div
        className="grid gap-3 @sm:grid-cols-2 @3xl:grid-cols-4"
        data-testid="usage-history-totals"
      >
        <StatCard
          label={t('stats.usage.tokens', 'Tokens')}
          value={hasRows ? formatUsageTokens(totals.totalTokens, intlLocale) : '—'}
          icon={<Sparkles className="size-4" />}
        />
        <StatCard
          label={
            totals.hasPartialCost
              ? t('stats.usage.estimate.partial', 'Partial API-equivalent estimate')
              : t('stats.usage.estimate.title', 'API-equivalent estimate')
          }
          value={formatUsageCost(totals.apiEquivalentCostUsd)}
          icon={<Coins className="size-4" />}
        />
        <StatCard
          label={t('stats.usage.days', 'Recorded days')}
          value={hasRows ? days.size.toLocaleString(intlLocale) : '—'}
          icon={<CalendarDays className="size-4" />}
        />
        <StatCard
          label={t('stats.usage.cache.title', 'Cache read share of input')}
          value={formatCacheReadShare(
            totals,
            intlLocale,
            t('stats.usage.format.notAvailable', 'n/a')
          )}
          icon={<DatabaseZap className="size-4" />}
        />
      </div>
      <div className="space-y-1 text-xs text-muted-foreground">
        <details>
          <summary className="cursor-pointer text-foreground">
            {t('stats.usage.estimate.calculation', 'How these figures are calculated')}
          </summary>
          <div className="space-y-1 pt-2">
            <p>
              {t(
                'stats.usage.estimate.explanation',
                'Dollar amounts are API-equivalent estimates from token logs, not subscription charges or billed spend. Unavailable model prices are excluded; OpenCode cost telemetry and Muse pricing are not treated as billing sources.'
              )}
            </p>
            {totals.unpricedTokens > 0 ? (
              <p>
                {t(
                  'stats.usage.estimate.unpriced',
                  '{{tokens}} tokens have no API price estimate.',
                  { tokens: totals.unpricedTokens.toLocaleString(intlLocale) }
                )}
              </p>
            ) : null}
            <p>
              {t(
                'stats.usage.cache.explanation',
                'Cache share = cache read / (new input + cache read + cache write). Cached input is included once; reasoning is already included in output.'
              )}
            </p>
          </div>
        </details>
        <p data-testid="usage-history-coverage">
          {t(
            'stats.usage.coverage.counts',
            'Recorded coverage: {{providers}} providers · {{models}} models · {{projects}} projects · {{days}} days.',
            {
              providers: new Set(rows.map((row) => row.provider)).size,
              models: new Set(rows.map((row) => row.model).filter((model) => model !== null)).size,
              projects: new Set(rows.map((row) => row.projectKey)).size,
              days: days.size
            }
          )}
        </p>
        {unattributed.length > 0 ? (
          <p data-testid="usage-history-account-coverage">
            {t(
              'stats.usage.account.coverage',
              '{{tokens}} tokens across {{rows}} rows have unknown account ownership and are excluded from named-account totals. Shared history and older records cannot be assigned from the current login.',
              {
                tokens: totalUsageHistory(unattributed).totalTokens.toLocaleString(intlLocale),
                rows: unattributed.length.toLocaleString(intlLocale)
              }
            )}
          </p>
        ) : null}
        {hasCoverageGap ? (
          <p>
            {t(
              'stats.usage.coverage.partial',
              'Coverage is incomplete. Disabled, unavailable or failed sources do not mean zero usage; totals include recorded rows only.'
            )}
          </p>
        ) : null}
      </div>
      <div
        className="grid gap-3 @sm:grid-cols-2 @3xl:grid-cols-4"
        data-testid="usage-history-sources"
      >
        {sources.map((source) => (
          <div
            key={source.provider}
            className="min-w-0 space-y-1 rounded-md border border-border p-3 text-xs"
          >
            <span className="font-medium text-foreground">
              {PROVIDERS.find((provider) => provider.value === source.provider)?.label}
            </span>
            <p className="text-muted-foreground">
              {source.status === 'unsupported'
                ? t('stats.usage.source.ownerUnsupported', 'History unavailable on this host')
                : source.status === 'loading'
                  ? t('stats.usage.source.loading', 'Loading scan state…')
                  : source.status === 'error'
                    ? t('stats.usage.source.failed', 'Historical source unavailable')
                    : !source.enabled
                      ? t('stats.usage.source.disabled', 'Tracking disabled')
                      : source.isScanning
                        ? t('stats.usage.source.scanning', 'Scanning logs…')
                        : source.lastScanCompletedAt === null
                          ? t('stats.usage.source.neverScanned', 'Not scanned yet')
                          : t('stats.usage.source.updated', 'Scanned {{time}}', {
                              time: new Date(source.lastScanCompletedAt).toLocaleString(intlLocale)
                            })}
            </p>
            {source.needsRescan ? (
              <p className="text-muted-foreground">
                {t(
                  'stats.usage.source.needsRescan',
                  'Saved totals need a new scan before they can be included. Refresh to rebuild history from available logs.'
                )}
              </p>
            ) : null}
            {source.error || source.failure ? (
              <p role="status" className="break-words text-destructive">
                {usageFailureMessage(source.failure ?? null, t) ?? source.error}
              </p>
            ) : null}
            {!source.enabled && source.status === 'ready' ? (
              <Button
                variant="outline"
                size="sm"
                disabled={isRefreshing}
                onClick={() => {
                  recordFeatureInteraction('usage-tracking')
                  void enable(source.provider)
                }}
              >
                {t('stats.usage.source.enable', 'Enable {{provider}}', {
                  provider:
                    PROVIDERS.find((provider) => provider.value === source.provider)?.label ??
                    source.provider
                })}
              </Button>
            ) : null}
          </div>
        ))}
      </div>
      {!hasRows ? (
        <p className="rounded-lg border border-dashed border-border p-5 text-sm text-muted-foreground">
          {!hasSupportedSource && !isRefreshing
            ? t(
                'stats.usage.history.ownerUnavailable',
                'Historical usage is unavailable from {{host}}. Check the host connection and update it if it does not support historical usage.',
                { host: ownerLabel ?? t('stats.usage.localHost', 'This device') }
              )
            : t(
                'stats.usage.history.empty',
                'No recorded usage matches this selection. Enable a provider, refresh its scan, or change the filters.'
              )}
        </p>
      ) : (
        <>
          <UsageHistoryDailyChart
            rows={rows}
            range={selection.range}
            selectedDay={selection.day}
            today={today}
            updating={isRefreshing}
            onDay={(day) => setSelection((current) => ({ ...current, day }))}
          />
          <UsageHistoryBreakdowns
            rows={rows}
            onModel={(model) => setSelection((current) => ({ ...current, model }))}
            onProject={(project) => setSelection((current) => ({ ...current, project }))}
            onAccount={(account) => setSelection((current) => ({ ...current, account }))}
            accountLabels={accountLabels}
          />
          {totals.sessions === null ? (
            <p className="text-xs text-muted-foreground">
              {t(
                'stats.usage.session.legacy',
                'Some cached rows have no session attribution. Their tokens remain in the ledger; a new scan rebuilds session detail from available logs.'
              )}
            </p>
          ) : null}
          <UsageHistorySessions rows={rows} accountLabels={accountLabels} />
        </>
      )}
    </div>
  )
}
