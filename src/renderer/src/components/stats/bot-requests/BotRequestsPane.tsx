import { useEffect, useState } from 'react'
import {
  Activity,
  CalendarDays,
  ChartNoAxesColumn,
  ChevronDown,
  Coins,
  Download,
  RefreshCw
} from 'lucide-react'
import type {
  BotRequestUsage,
  BotUsageRange
} from '#shared/agent-usage/analytics/bot-request-usage'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { StatCard } from '../StatCard'
import { UsageFilterRadioGroup } from '../UsageTrackingPaneShell'
import { formatTokens, formatUpdatedAt } from '../usage-formatters'
import { BotUsageBars } from './BotUsageBars'
import { BotUsageDetails } from './BotUsageDetails'
import { saveUsageReport } from './bot-usage-export'
import { botUsageLabels, elapsed, tokenCount, usageCost } from './bot-usage-labels'
import {
  botUsageRows,
  excludedFromCoverage,
  completedUsage,
  usageTotals,
  type UsageSelection
} from './bot-usage-model'

type Props = { onOverview: () => void }

export function BotRequestsPane({ onOverview }: Props) {
  const [range, setRange] = useState<BotUsageRange>('7d')
  const [revision, setRevision] = useState(0)
  return (
    <ReportLoader
      key={range + revision}
      range={range}
      onRange={setRange}
      onRefresh={() => setRevision(revision + 1)}
      onOverview={onOverview}
    />
  )
}

type Controls = Props & {
  range: BotUsageRange
  onRange: (range: BotUsageRange) => void
  onRefresh: () => void
}

function ReportLoader(props: Controls) {
  const { range } = props
  const host = useAppStoreKey('statsHost')
  const [report, setReport] = useState<BotRequestUsage | 'error' | 'loading' | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const delay = window.setTimeout(() => setReport('loading'), 200)
    const timeoutMs = 120_000
    // Bound the entire read, including local subscriptions that only observe the signal.
    const deadline = window.setTimeout(() => {
      setReport('error')
      controller.abort()
    }, timeoutMs)
    void callRuntimeRpc(
      host,
      'usage.botRequests',
      { range },
      { timeoutMs, signal, abortableLocal: true }
    )
      .then((result) => {
        if (!signal.aborted) {
          setReport(result)
        }
      })
      .catch(() => {
        if (!signal.aborted) {
          setReport('error')
        }
      })
      .finally(() => {
        window.clearTimeout(delay)
        window.clearTimeout(deadline)
      })
    return () => {
      window.clearTimeout(delay)
      window.clearTimeout(deadline)
      controller.abort()
    }
  }, [host, range])
  return <BotRequestsView {...props} report={report} />
}

function ReportExport({ report }: { report: BotRequestUsage }) {
  const t = useTranslate()
  const [state, setState] = useState<'ready' | 'saving' | 'error'>('ready')
  async function save(format: 'json' | 'csv') {
    setState('saving')
    try {
      await saveUsageReport(report, format)
      setState('ready')
    } catch {
      setState('error')
    }
  }
  return (
    <>
      {state === 'error' && (
        <span role="alert" className="text-xs text-destructive">
          {t('stats.botUsage.saveError', 'Could not save report')}
        </span>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="sm" variant="outline" disabled={state === 'saving'}>
            <Download className="size-3.5" />
            {t('stats.botUsage.export', 'Export report')}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {(['csv', 'json'] as const).map((format) => (
            <DropdownMenuItem key={format} onSelect={() => void save(format)}>
              {format.toUpperCase()}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )
}

function UsageBreakdown({ report, onOverview }: Props & { report: BotRequestUsage }) {
  const t = useTranslate()
  const locale = useIntlLocale()
  const labels = botUsageLabels(t)
  const [selection, setSelection] = useState<UsageSelection | null>(null)
  const totals = usageTotals(report.turns)
  const completed = completedUsage(report)
  const observed = report.providers.reduce((sum, p) => sum + p.observed, 0)
  const unlinked = report.providers.reduce((sum, p) => sum + p.unlinked, 0)
  const reasons = new Map<string, number>()
  for (const turn of report.turns) {
    const label = turn.gap
      ? labels.gap[turn.gap]
      : excludedFromCoverage(turn)
        ? labels.outcome[turn.outcome]
        : null
    if (label) {
      reasons.set(label, (reasons.get(label) ?? 0) + 1)
    }
  }
  const sources = report.providers.filter((p) => p.enabled)
  const balance = sources.some((p) => p.scannedAt) && (
    <p className="text-xs leading-relaxed text-muted-foreground">
      {t(
        'stats.botUsage.balance',
        '{{observed}} observed tokens include {{other}} from other activity or unmatched receipts.',
        {
          observed: observed.toLocaleString(locale),
          other: unlinked.toLocaleString(locale)
        }
      )}
    </p>
  )
  return (
    <>
      {report.truncated && (
        <p role="status" className="text-xs text-muted-foreground">
          {t(
            'stats.botUsage.incomplete',
            'Limited history. Some chats or receipts could not be included.'
          )}
        </p>
      )}
      {!sources.length && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
          {t(
            'stats.botUsage.enable',
            'Turn on Claude or Codex tracking in Overview to measure bot usage.'
          )}
          <Button variant="outline" size="sm" onClick={onOverview}>
            {t('auto.components.stats.StatsPane.b2cf4310ce', 'Overview')}
          </Button>
        </div>
      )}
      {report.turns.length > 0 ? (
        <div className="space-y-4">
          <div className="grid gap-3 @md:grid-cols-3">
            <StatCard
              label={t('stats.botUsage.linked', 'Bot tokens')}
              value={tokenCount(totals, locale)}
              icon={<Activity className="size-4" />}
            />
            <StatCard
              label={t(
                'auto.components.stats.CodexUsagePane.1a18fbd56b',
                'Est. API-equivalent cost'
              )}
              value={usageCost(totals, locale)}
              icon={<Coins className="size-4" />}
            />
            <StatCard
              label={t('stats.botUsage.measured', 'Measured / eligible')}
              value={`${totals.measured.toLocaleString(locale)} / ${totals.eligible.toLocaleString(locale)}`}
              icon={<ChartNoAxesColumn className="size-4" />}
            />
          </div>
          <BotUsageBars
            labels={labels}
            rows={botUsageRows(report)}
            selection={selection}
            onSelect={setSelection}
          />
          <div className="space-y-1 px-1 text-xs leading-relaxed text-muted-foreground">
            {reasons.size > 0 && (
              <p>
                {[...reasons]
                  .map(([label, value]) => `${label} ${value.toLocaleString(locale)}`)
                  .join(' · ')}
              </p>
            )}
            {balance}
            {totals.missingPrice > 0 && (
              <p>{t('stats.botUsage.unpriced', '* Estimates exclude unpriced models.')}</p>
            )}
            {(totals.tokens > 0 || completed) && (
              <p>
                {[
                  totals.tokens > 0 &&
                    t('stats.botUsage.retryShare', 'Retry share {{value}}', {
                      value: (totals.retries / totals.tokens).toLocaleString(locale, {
                        style: 'percent',
                        maximumFractionDigits: 1
                      })
                    }),
                  completed &&
                    t(
                      'stats.botUsage.results',
                      '{{tokens}} tokens per completed request · Median {{median}} · p95 {{p95}} (n = {{count}})',
                      {
                        tokens: formatTokens(completed.perResult, locale),
                        median: elapsed(completed.median, locale),
                        p95: elapsed(completed.p95, locale),
                        count: completed.count
                      }
                    )
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            )}
          </div>
          <BotUsageDetails
            report={report}
            labels={labels}
            selection={selection}
            onClear={() => setSelection(null)}
          />
        </div>
      ) : (
        sources.length > 0 && (
          <div className="space-y-1 py-6 text-center">
            <p className="text-sm text-muted-foreground">
              {t('stats.botUsage.empty', 'No bot activity was found for this period.')}
            </p>
            {balance}
          </div>
        )
      )}
      <div className="space-y-1 border-t border-border/60 pt-3 text-2xs text-muted-foreground">
        <p>
          {report.from} – {report.through}
        </p>
        <p>
          {report.providers
            .map(
              (p) =>
                `${p.provider === 'codex' ? 'Codex' : 'Claude'} · ${p.enabled ? formatUpdatedAt(p.scannedAt, t, locale) : labels.gap.disabled}`
            )
            .join('  ·  ')}
        </p>
        <p>
          {t(
            'stats.botUsage.estimates',
            'Estimates use API rates. Billed spend and subscription quotas are separate.'
          )}
        </p>
      </div>
    </>
  )
}

function BotRequestsView({
  report,
  range,
  onRange,
  onRefresh,
  onOverview
}: Controls & { report: BotRequestUsage | 'error' | 'loading' | null }) {
  const t = useTranslate()
  const ranges = {
    '7d': t('auto.components.stats.CodexUsagePane.rangeLast7Days', 'Last 7 days'),
    '30d': t('auto.components.stats.CodexUsagePane.rangeLast30Days', 'Last 30 days'),
    '90d': t('auto.components.stats.CodexUsagePane.rangeLast90Days', 'Last 90 days')
  }
  return (
    <div className="@container space-y-4 rounded-lg border border-border/60 bg-card/30 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="outline">
              <CalendarDays className="size-3.5" />
              {ranges[range]}
              <ChevronDown className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <UsageFilterRadioGroup
              label={t('auto.components.stats.CodexUsagePane.89162e019b', 'Range')}
              value={range}
              onValueChange={onRange}
              options={(['7d', '30d', '90d'] as const).map((value) => ({
                value,
                label: ranges[value]
              }))}
            />
          </DropdownMenuContent>
        </DropdownMenu>
        <div className="flex flex-wrap items-center gap-2">
          {report && typeof report !== 'string' && report.turns.length > 0 && (
            <ReportExport report={report} />
          )}
          <Button
            variant="ghost"
            size="sm"
            onClick={onRefresh}
            disabled={!report || report === 'loading'}
          >
            <RefreshCw className="size-3.5" />
            {t('usage.failure.retry', 'Refresh')}
          </Button>
        </div>
      </div>
      {report === 'error' ? (
        <p role="alert" className="text-sm text-muted-foreground">
          {t(
            'stats.botUsage.error',
            'Could not load bot usage. Refresh or update the selected host.'
          )}
        </p>
      ) : report === 'loading' ? (
        <div role="status" className="flex h-32 items-center justify-center">
          <LoadingSpinner className="size-4" />
          <span className="sr-only">{t('common.loading', 'Loading…')}</span>
        </div>
      ) : (
        report && <UsageBreakdown report={report} onOverview={onOverview} />
      )}
    </div>
  )
}
