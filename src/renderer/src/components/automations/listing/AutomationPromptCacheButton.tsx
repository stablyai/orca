import React from 'react'
import { DatabaseZap } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { RAIL_PAGE_HIDE_NARROW } from '@/components/rail-page/RailPageHeader'
import { useBots } from '@/lib/bot-catalog'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { AutomationListViewItem } from './automation-list-view'
import { automationListBotHost, rowOnBotHost } from './automation-list-bot-host'
import type { PromptCacheSummary } from '../../../../../shared/agent-usage/prompt-cache/prompt-cache-stats'
import {
  automationPromptCacheRows,
  formatPromptCacheFloor,
  formatPromptCacheRate,
  formatPromptCacheSaved
} from '../runs/automation-prompt-cache-model'

function SummaryCells({
  summary,
  intlLocale
}: {
  summary: PromptCacheSummary
  intlLocale: string
}): React.JSX.Element {
  return (
    <>
      <td className="px-2 py-1 text-right tabular-nums">{formatPromptCacheRate(summary.first)}</td>
      <td className="px-2 py-1 text-right tabular-nums">
        {formatPromptCacheRate(summary.resumed)}
      </td>
      <td className="py-1 pl-2 text-right tabular-nums">
        {formatPromptCacheSaved(summary, intlLocale)}
      </td>
    </>
  )
}

/** Cache hit rates per bot and automation, plus their total, from the listed usage summaries. */
export function AutomationPromptCacheButton({
  items,
  desktopAliasEnvironmentId
}: {
  items: readonly AutomationListViewItem[]
  desktopAliasEnvironmentId: string | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const bots = useBots()
  const report = React.useMemo(() => {
    // A bot id names a bot only on its own host, so a name matches only rows from that host.
    const botHosts = bots.map((bot) => ({
      bot,
      host: automationListBotHost(bot.hostId, desktopAliasEnvironmentId)
    }))
    const rows = items.flatMap((item) => (item.kind === 'local' ? [item.row] : []))
    return automationPromptCacheRows(
      rows,
      (botId, row) =>
        botHosts.find(({ bot, host }) => bot.id === botId && rowOnBotHost(row, host))?.bot.name ??
        null
    )
  }, [bots, desktopAliasEnvironmentId, items])
  if (report.rows.length === 0) {
    return null
  }
  const label = t('auto.components.automations.promptCache.label', 'Prompt cache')
  const shortRuns = report.total.short.runs
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="toolbar" aria-label={label}>
          <DatabaseZap className="size-3.5" />
          <span className={RAIL_PAGE_HIDE_NARROW}>{label}</span>
          <span className="tabular-nums text-muted-foreground">
            {formatPromptCacheRate(report.total.first)}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[26rem]" aria-label={label} wheelScroll>
        <div className="p-3">
          <div className="text-sm font-semibold">{label}</div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {t(
              'auto.components.automations.promptCache.description',
              'Share of prompt tokens served from the provider cache. Runs under {{floor}} prompt tokens are left out of the rates.',
              { floor: formatPromptCacheFloor(intlLocale) }
            )}
          </p>
          <div className="scrollbar-sleek mt-2 max-h-80 overflow-y-auto">
            <table className="w-full text-xs">
              <thead className="text-muted-foreground">
                <tr>
                  <th className="w-full py-1 pr-2 text-left font-normal">
                    {t('auto.components.automations.promptCache.name', 'Name')}
                  </th>
                  <th className="whitespace-nowrap px-2 py-1 text-right font-normal">
                    {t('auto.components.automations.promptCache.first', 'First runs')}
                  </th>
                  <th className="whitespace-nowrap px-2 py-1 text-right font-normal">
                    {t('auto.components.automations.promptCache.resumed', 'Resumed')}
                  </th>
                  <th className="whitespace-nowrap py-1 pl-2 text-right font-normal">
                    {t('auto.components.automations.promptCache.savedColumn', 'Tokens saved')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {report.rows.map((row) => (
                  <tr key={row.key} className="border-t border-border/60">
                    <td className="max-w-0 truncate py-1 pr-2" title={row.label}>
                      {row.kind === 'bot'
                        ? t('auto.components.automations.promptCache.botRow', '{{name}} (bot)', {
                            name: row.label
                          })
                        : row.label}
                    </td>
                    <SummaryCells summary={row.summary} intlLocale={intlLocale} />
                  </tr>
                ))}
                <tr className="border-t border-border font-semibold">
                  <td className="py-1 pr-2">
                    {t('auto.components.automations.promptCache.total', 'Total')}
                  </td>
                  <SummaryCells summary={report.total} intlLocale={intlLocale} />
                </tr>
              </tbody>
            </table>
          </div>
          {shortRuns > 0 ? (
            <p className="mt-2 text-xs text-muted-foreground">
              {t(
                'auto.components.automations.promptCache.shortDetail',
                '{{count}} short runs: {{rate}} from cache, left out above.',
                {
                  count: shortRuns,
                  rate: formatPromptCacheRate(report.total.short),
                  defaultValue_one: '{{count}} short run: {{rate}} from cache, left out above.'
                }
              )}
            </p>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  )
}
