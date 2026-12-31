import React from 'react'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import {
  hasPromptCacheRuns,
  mergePromptCacheSummaries,
  promptCacheTokensSaved,
  type PromptCacheSummary
} from '#shared/agent-usage/prompt-cache/prompt-cache-stats'
import type { PromptCacheItem } from '#shared/agent-usage/prompt-cache/prompt-cache-breakdown'
import { formatPromptCacheRate, formatPromptCacheSaved } from './prompt-cache-format'

function itemLabel(item: PromptCacheItem, t: Translate): string {
  switch (item.kind) {
    case 'bot':
      return t('auto.components.stats.promptCache.botRow', '{{name}} (bot)', {
        name: item.label
      })
    case 'workers':
      return t('auto.components.stats.promptCache.workersRow', '{{agent}} workers', {
        agent: isTuiAgent(item.label) ? getAgentLabel(item.label) : item.label
      })
    case 'automation':
      return item.label
  }
}

const count = (value: number, intlLocale: string): string =>
  value > 0 ? value.toLocaleString(intlLocale) : '—'

function Cells({
  summary,
  intlLocale
}: {
  summary: PromptCacheSummary
  intlLocale: string
}): React.JSX.Element {
  return (
    <>
      <td className="px-2 py-1 text-right tabular-nums">
        {formatPromptCacheRate(summary.first, intlLocale)}
      </td>
      <td className="px-2 py-1 text-right tabular-nums">
        {formatPromptCacheRate(summary.resumed, intlLocale)}
      </td>
      <td className="px-2 py-1 text-right tabular-nums">
        {formatPromptCacheSaved(summary, intlLocale)}
      </td>
      <td className="px-2 py-1 text-right tabular-nums">{count(summary.short.runs, intlLocale)}</td>
      <td className="py-1 pl-2 text-right tabular-nums">
        {count(summary.unknownRuns, intlLocale)}
      </td>
    </>
  )
}

/** Hit rates per automation, bot and worker agent, most tokens saved first, and their total. */
export function PromptCacheItemsTable({
  items
}: {
  items: readonly PromptCacheItem[]
}): React.JSX.Element | null {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const shown = items
    .filter((item) => hasPromptCacheRuns(item.summary))
    .sort((a, b) => promptCacheTokensSaved(b.summary) - promptCacheTokensSaved(a.summary))
  if (shown.length === 0) {
    return null
  }
  const total = mergePromptCacheSummaries(shown.map((item) => item.summary))
  return (
    <div className="rounded-lg border border-border/50 bg-card/60 px-3 py-2">
      <table className="w-full text-xs">
        <thead className="text-muted-foreground">
          <tr>
            <th className="w-full py-1 pr-2 text-left font-normal">
              {t('auto.components.stats.promptCache.name', 'Name')}
            </th>
            <th className="whitespace-nowrap px-2 py-1 text-right font-normal">
              {t('auto.components.stats.promptCache.first', 'First runs')}
            </th>
            <th className="whitespace-nowrap px-2 py-1 text-right font-normal">
              {t('auto.components.stats.promptCache.resumed', 'Resumed')}
            </th>
            <th className="whitespace-nowrap px-2 py-1 text-right font-normal">
              {t('auto.components.stats.promptCache.savedColumn', 'Tokens saved')}
            </th>
            <th className="whitespace-nowrap px-2 py-1 text-right font-normal">
              {t('auto.components.stats.PromptCacheItemsTable.shortColumn', 'Short runs')}
            </th>
            <th className="whitespace-nowrap py-1 pl-2 text-right font-normal">
              {t('auto.components.stats.PromptCacheStatsSection.unknownColumn', 'Unknown')}
            </th>
          </tr>
        </thead>
        <tbody>
          {shown.map((item) => (
            <tr key={`${item.kind}:${item.key}`} className="border-t border-border/60">
              <td className="max-w-0 truncate py-1 pr-2" title={itemLabel(item, t)}>
                {itemLabel(item, t)}
              </td>
              <Cells summary={item.summary} intlLocale={intlLocale} />
            </tr>
          ))}
          <tr className="border-t border-border font-semibold">
            <td className="py-1 pr-2">{t('auto.components.stats.promptCache.total', 'Total')}</td>
            <Cells summary={total} intlLocale={intlLocale} />
          </tr>
        </tbody>
      </table>
    </div>
  )
}
