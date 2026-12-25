import { useEffect, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import {
  botWakeTokens,
  type BotWakeSource,
  type BotWakeUsageReport,
  type BotWakeUsageRow
} from '../../../../shared/agent-usage/analytics/bot-wake-usage'
import { useTranslate, useIntlLocale, type Translate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'

type Days = 7 | 30 | 90

function sourceLabels(t: Translate): Record<BotWakeSource, string> {
  return {
    message: t('auto.components.stats.BotWakeUsagePane.direct', 'Direct messages'),
    'bot-mail': t('auto.components.stats.BotWakeUsagePane.botMail', 'Bot messages'),
    'worker-report': t('auto.components.stats.BotWakeUsagePane.worker', 'Worker reports'),
    item: t('auto.components.stats.BotWakeUsagePane.item', 'Item updates'),
    scheduled: t('auto.components.stats.BotWakeUsagePane.scheduled', 'Scheduled automations'),
    'manual-automation': t('auto.components.stats.BotWakeUsagePane.manual', 'Manual automations'),
    'look-around': t('auto.components.stats.BotWakeUsagePane.lookAround', 'Look Around'),
    external: t('auto.components.stats.BotWakeUsagePane.external', 'External events'),
    combined: t('auto.components.stats.BotWakeUsagePane.combined', 'Combined sources'),
    unknown: t('auto.components.stats.BotWakeUsagePane.unknown', 'Unknown source')
  }
}

function sumRows(rows: BotWakeUsageRow[]) {
  return rows.reduce(
    (total, row) => ({
      wakes: total.wakes + row.wakes,
      tokens: total.tokens + botWakeTokens(row.usage),
      fresh: total.fresh + row.usage.inputTokens + row.usage.cacheCreationInputTokens,
      cached: total.cached + row.usage.cacheReadInputTokens,
      output: total.output + row.usage.outputTokens
    }),
    { wakes: 0, tokens: 0, fresh: 0, cached: 0, output: 0 }
  )
}

export function BotWakeUsageView({ report }: { report: BotWakeUsageReport }): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 })
  const share = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 })
  const labels = sourceLabels(t)
  const bots = report.bots
    .map((bot) => ({ ...bot, total: sumRows(bot.rows) }))
    .sort((a, b) => b.total.tokens - a.total.tokens || a.name.localeCompare(b.name, locale))
  const headings = [
    t('auto.components.stats.BotWakeUsagePane.source', 'Wake source'),
    t('auto.components.stats.BotWakeUsagePane.wakes', 'Measured wakes'),
    t('auto.components.stats.BotWakeUsagePane.tokens', 'Tokens'),
    t('auto.components.stats.BotWakeUsagePane.share', 'Share'),
    t('auto.components.stats.BotWakeUsagePane.average', 'Tokens per wake'),
    t('auto.components.stats.BotWakeUsagePane.fresh', 'Fresh input'),
    t('auto.components.stats.BotWakeUsagePane.cached', 'Cache reads'),
    t('auto.components.stats.BotWakeUsagePane.output', 'Output')
  ]

  if (!bots.length) {
    return (
      <p className="py-4 text-sm text-muted-foreground">
        {t('auto.components.stats.BotWakeUsagePane.noBots', 'No bots on this host.')}
      </p>
    )
  }

  return (
    <div className="divide-y divide-border rounded-lg border border-border">
      {bots.map((bot, index) => {
        const grouped = Map.groupBy(bot.rows, (row) => row.source)
        const sources = [...grouped]
          .map(([source, details]) => ({ source, details, total: sumRows(details) }))
          .sort((a, b) => b.total.tokens - a.total.tokens)
        return (
          <details key={bot.id} open={index === 0} className="group">
            <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-sm focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
              <ChevronRight
                className="size-4 shrink-0 text-muted-foreground group-open:rotate-90"
                aria-hidden
              />
              <span className="min-w-0 flex-1 truncate font-medium" title={bot.name}>
                {bot.name}
              </span>
              <span className="shrink-0 tabular-nums text-muted-foreground">
                {t('auto.components.stats.BotWakeUsagePane.tokenCount', '{{value0}} tokens', {
                  value0: number.format(bot.total.tokens)
                })}
              </span>
            </summary>
            {sources.length ? (
              <div className="overflow-x-auto scrollbar-sleek">
                <table
                  className="w-full whitespace-nowrap text-xs tabular-nums"
                  aria-label={bot.name}
                >
                  <thead className="border-y border-border text-muted-foreground">
                    <tr>
                      {headings.map((heading, column) => (
                        <th
                          key={heading}
                          scope="col"
                          className={
                            column === 0
                              ? 'px-4 py-2 text-left font-medium'
                              : 'px-3 py-2 text-right font-medium'
                          }
                        >
                          {heading}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {sources.map(({ source, details, total }) => (
                      <tr key={source}>
                        <th scope="row" className="px-4 py-2.5 text-left font-medium">
                          {details.some((row) => row.detail) ? (
                            <details className="group/source">
                              <summary className="flex cursor-pointer list-none items-center gap-1 focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
                                <ChevronRight
                                  className="size-3 group-open/source:rotate-90"
                                  aria-hidden
                                />
                                {labels[source]}
                              </summary>
                              <ul className="mt-1.5 space-y-1 pl-4 text-muted-foreground">
                                {details.map((row) => (
                                  <li key={row.detail ?? ''}>
                                    <span className="mr-2">
                                      {row.detail ??
                                        t(
                                          'auto.components.stats.BotWakeUsagePane.unnamed',
                                          'Other or unnamed'
                                        )}
                                    </span>
                                    {number.format(botWakeTokens(row.usage))}
                                  </li>
                                ))}
                              </ul>
                            </details>
                          ) : (
                            labels[source]
                          )}
                        </th>
                        <td className="px-3 text-right">{number.format(total.wakes)}</td>
                        <td className="px-3 text-right">{number.format(total.tokens)}</td>
                        <td className="px-3 text-right">
                          {share.format(bot.total.tokens ? total.tokens / bot.total.tokens : 0)}
                        </td>
                        <td className="px-3 text-right">
                          {number.format(total.tokens / total.wakes)}
                        </td>
                        <td className="px-3 text-right">{number.format(total.fresh)}</td>
                        <td className="px-3 text-right">{number.format(total.cached)}</td>
                        <td className="px-3 text-right">{number.format(total.output)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="px-4 py-2 text-xs text-muted-foreground">
                {t(
                  'auto.components.stats.BotWakeUsagePane.empty',
                  'No measured wakes in this range.'
                )}
              </p>
            )}
            {bot.unmeasuredTurns > 0 && (
              <p className="px-4 py-2 text-xs text-muted-foreground">
                {t(
                  'auto.components.stats.BotWakeUsagePane.unmeasured',
                  'Turns without token measurements: {{count}}',
                  { count: bot.unmeasuredTurns }
                )}
              </p>
            )}
            {bot.unavailableChats > 0 && (
              <p className="px-4 py-2 text-xs text-muted-foreground">
                {t(
                  'auto.components.stats.BotWakeUsagePane.unavailableChats',
                  'Chats without a readable journal: {{count}}',
                  { count: bot.unavailableChats }
                )}
              </p>
            )}
          </details>
        )
      })}
    </div>
  )
}

export function BotWakeUsagePane(): React.JSX.Element {
  const t = useTranslate()
  const host = useAppStoreKey('statsHost')
  const [days, setDays] = useState<Days>(7)
  const [result, setResult] = useState<{ days: Days; report: BotWakeUsageReport | null }>()
  useEffect(() => {
    const controller = new AbortController()
    void callRuntimeRpc<BotWakeUsageReport>(
      host,
      'bots.wakeUsage',
      { days },
      { signal: controller.signal, abortableLocal: true }
    ).then(
      (report) => {
        if (!controller.signal.aborted) {
          setResult({ days, report })
        }
      },
      () => {
        if (!controller.signal.aborted) {
          setResult({ days, report: null })
        }
      }
    )
    return () => controller.abort()
  }, [host, days])
  const current = result?.days === days ? result : undefined

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          {t(
            'auto.components.stats.BotWakeUsagePane.coverage',
            'Claude main-thread usage recorded on this host. Fresh input includes cache writes.'
          )}
        </p>
        <Select
          value={String(days)}
          onValueChange={(value) => {
            setResult(undefined)
            setDays(value === '30' ? 30 : value === '90' ? 90 : 7)
          }}
        >
          <SelectTrigger
            size="sm"
            aria-label={t('auto.components.stats.BotWakeUsagePane.range', 'Bot usage date range')}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="7">
              {t('auto.components.stats.ClaudeUsagePane.rangeLast7Days', 'Last 7 days')}
            </SelectItem>
            <SelectItem value="30">
              {t('auto.components.stats.ClaudeUsagePane.rangeLast30Days', 'Last 30 days')}
            </SelectItem>
            <SelectItem value="90">
              {t('auto.components.stats.ClaudeUsagePane.rangeLast90Days', 'Last 90 days')}
            </SelectItem>
          </SelectContent>
        </Select>
      </div>
      {current?.report ? (
        <BotWakeUsageView report={current.report} />
      ) : (
        <p
          role="status"
          className="rounded-lg border border-border px-4 py-3 text-sm text-muted-foreground"
        >
          {current
            ? t(
                'auto.components.stats.BotWakeUsagePane.unavailable',
                'Bot wake usage is unavailable on this host.'
              )
            : t('auto.components.stats.BotWakeUsagePane.loading', 'Loading bot wake usage…')}
        </p>
      )}
    </div>
  )
}
