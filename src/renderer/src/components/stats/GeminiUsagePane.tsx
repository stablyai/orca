import { CalendarDays, Coins, Database, RefreshCw, Sparkles } from 'lucide-react'
import type { GeminiUsageSource } from '../../../../shared/agent-usage/analytics/gemini-usage-types'
import { Button } from '../ui/button'
import { StatCard } from './StatCard'
import { UsageDailyTokenChart } from './UsageDailyTokenChart'
import { ClaudeUsageLoadingState } from './ClaudeUsageLoadingState'
import { formatTokens, formatUpdatedAt } from './usage-formatters'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useGeminiUsage } from './use-gemini-usage'

const sourceLabels: Record<GeminiUsageSource, string> = {
  orca: 'Orca',
  cli: 'Antigravity CLI',
  desktop: 'Antigravity'
}

export function GeminiUsagePane(): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const { snapshot, error, busy, refresh } = useGeminiUsage()
  const quota = useAppStoreKey('rateLimits', (rateLimits) => rateLimits.antigravity)

  const totals = snapshot?.totals
  const cost = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'USD',
    currencyDisplay: 'code'
  })
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 })
  const quotaWindows =
    quota?.status === 'ok'
      ? [
          {
            label: t('auto.components.stats.GeminiUsagePane.session', '5-hour quota'),
            value: quota.session
          },
          {
            label: t('auto.components.stats.GeminiUsagePane.weekly', 'Weekly quota'),
            value: quota.weekly
          }
        ]
      : []

  return (
    <section className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h4 className="font-semibold">
            {t('auto.components.stats.GeminiUsagePane.title', 'Gemini usage')}
          </h4>
          <p className="text-xs text-muted-foreground">
            {formatUpdatedAt(snapshot?.scannedAt ?? null, t, locale)}
          </p>
        </div>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          disabled={busy}
          onClick={() => void refresh()}
          aria-label={t('auto.components.stats.GeminiUsagePane.refresh', 'Refresh Gemini usage')}
        >
          <RefreshCw className="size-4" />
        </Button>
      </div>
      {error ? (
        <p role="status" className="text-sm text-destructive">
          {t(
            'auto.components.stats.GeminiUsagePane.error',
            'Could not refresh Gemini usage. Use Refresh to retry.'
          )}
        </p>
      ) : null}
      {snapshot?.incompleteDatabases ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t(
            'auto.components.stats.GeminiUsagePane.incomplete',
            'Some local records could not be read. Totals may be incomplete.'
          )}
        </p>
      ) : null}
      {!snapshot && !error ? (
        <ClaudeUsageLoadingState
          title={t('auto.components.stats.GeminiUsagePane.modelFamily', 'Gemini')}
        />
      ) : null}
      {snapshot && totals && totals.requests === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t(
            'auto.components.stats.GeminiUsagePane.empty',
            'No Gemini token history found on this computer.'
          )}
        </p>
      ) : null}
      {snapshot && totals && totals.requests > 0 ? (
        <>
          <div className="grid grid-cols-2 gap-3">
            <StatCard
              label={t('auto.components.stats.GeminiUsagePane.tokens', 'Total tokens')}
              value={formatTokens(totals.total, locale)}
              icon={<Sparkles className="size-4" />}
            />
            <StatCard
              label={t('auto.components.stats.GeminiUsagePane.cost', 'API cost estimate')}
              value={
                totals.unpricedRequests === totals.requests ? '—' : cost.format(totals.costUsd)
              }
              icon={<Coins className="size-4" />}
            />
            <StatCard
              label={t('auto.components.stats.GeminiUsagePane.days', 'Active days')}
              value={snapshot.daily.length.toLocaleString(locale)}
              icon={<CalendarDays className="size-4" />}
            />
            <StatCard
              label={t('auto.components.stats.GeminiUsagePane.cache', 'Input cache hit rate')}
              value={
                totals.input + totals.cached
                  ? percent.format(totals.cached / (totals.input + totals.cached))
                  : '—'
              }
              icon={<Database className="size-4" />}
            />
          </div>
          <UsageDailyTokenChart
            title={t('auto.components.stats.GeminiUsagePane.daily', 'Daily usage')}
            description={t(
              'auto.components.stats.GeminiUsagePane.chart',
              'Most recent 10 active days'
            )}
            tokensLabel="tokens"
            daily={snapshot.daily}
            firstSeriesAt="bottom"
            total={(entry) => entry.total}
            series={[
              {
                key: 'cached',
                label: t('auto.components.stats.GeminiUsagePane.cached', 'Cached input'),
                className: 'bg-chart-1',
                value: (entry) => entry.cached
              },
              {
                key: 'input',
                label: t('auto.components.stats.GeminiUsagePane.fresh', 'New input'),
                className: 'bg-chart-2',
                value: (entry) => entry.input
              },
              {
                key: 'output',
                label: t('auto.components.stats.GeminiUsagePane.output', 'Output'),
                className: 'bg-chart-3',
                value: (entry) => entry.output
              }
            ]}
          />
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.stats.GeminiUsagePane.mix',
              'New input {{input}} · Cached input {{cache}} · Output {{output}}, including {{reasoning}} reasoning tokens',
              {
                input: formatTokens(totals.input, locale),
                cache: formatTokens(totals.cached, locale),
                output: formatTokens(totals.output, locale),
                reasoning: formatTokens(totals.reasoning, locale)
              }
            )}
          </p>
          <div className="rounded-lg border border-border/60 bg-card/40 p-4">
            <h4 className="text-sm font-semibold">
              {t('auto.components.stats.GeminiUsagePane.models', 'By model')}
            </h4>
            <ul className="divide-y divide-border/60 text-sm">
              {snapshot.models.map((entry) => (
                <li className="flex items-center justify-between gap-3 py-2" key={entry.model}>
                  <span>{entry.model}</span>
                  <span
                    className="text-right tabular-nums"
                    title={entry.total.toLocaleString(locale)}
                  >
                    {formatTokens(entry.total, locale)}
                  </span>
                </li>
              ))}
            </ul>
            <h4 className="mt-3 text-sm font-semibold">
              {t('auto.components.stats.GeminiUsagePane.sources', 'By source')}
            </h4>
            <ul className="divide-y divide-border/60 text-sm">
              {snapshot.sources.map((entry) => (
                <li className="flex items-center justify-between gap-3 py-2" key={entry.source}>
                  <span>{sourceLabels[entry.source]}</span>
                  <span
                    className="text-right tabular-nums"
                    title={entry.total.toLocaleString(locale)}
                  >
                    {formatTokens(entry.total, locale)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.stats.GeminiUsagePane.scope',
              'Local Antigravity conversations. API estimates use Google Cloud Standard Global token rates. Subscription charges are billed separately.'
            )}
          </p>
          {totals.unpricedRequests > 0 ? (
            <p className="text-xs text-muted-foreground">
              {t(
                'auto.components.stats.GeminiUsagePane.unpriced',
                '{{requests}} requests have no known API price.',
                { requests: totals.unpricedRequests }
              )}
            </p>
          ) : null}
        </>
      ) : null}
      {quotaWindows.some(({ value }) => value) ? (
        <div className="rounded-lg border border-border/60 bg-card/40 p-4">
          <h4 className="text-sm font-semibold">
            {t('auto.components.stats.GeminiUsagePane.quota', 'Antigravity quota')}
          </h4>
          {quotaWindows.map(({ label, value }) =>
            value ? (
              <div
                key={label}
                className="flex flex-wrap items-center justify-between gap-2 py-1 text-sm"
              >
                <span>{label}</span>
                <span>
                  {t('auto.components.stats.GeminiUsagePane.remaining', '{{value}} remaining', {
                    value: percent.format(1 - value.usedPercent / 100)
                  })}
                  {value.resetsAt ? (
                    <span className="ml-2 text-xs text-muted-foreground">
                      {t('auto.components.stats.GeminiUsagePane.resets', 'Resets {{time}}', {
                        time: new Date(value.resetsAt).toLocaleString(locale)
                      })}
                    </span>
                  ) : null}
                </span>
              </div>
            ) : null
          )}
        </div>
      ) : null}
    </section>
  )
}
