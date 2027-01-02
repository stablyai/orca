import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { USAGE_PARTS, type botUsageRows, type UsageSelection } from './bot-usage-model'
import { tokenCount, usageCost, type BotUsageLabels } from './bot-usage-labels'

const COLORS = {
  input: 'bg-sky-500/80',
  cacheRead: 'bg-amber-500/70',
  cacheWrite: 'bg-fuchsia-500/70',
  output: 'bg-emerald-500/80'
}

type Props = {
  labels: BotUsageLabels
  rows: ReturnType<typeof botUsageRows>
  selection: UsageSelection | null
  onSelect: (selection: UsageSelection | null) => void
}

export function BotUsageBars({ rows, labels, selection, onSelect }: Props) {
  const locale = useIntlLocale()
  const t = useTranslate()
  const [limit, setLimit] = useState(8)
  const max = Math.max(1, ...rows.map((row) => row.totals.tokens))
  return (
    <div className="@container space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-semibold">{t('stats.botUsage.executor', 'Usage by bot')}</h4>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-muted-foreground">
          {USAGE_PARTS.map((key) => (
            <span key={key} className="inline-flex items-center gap-1.5">
              <span className={cn('size-2 rounded-sm', COLORS[key])} />
              {labels.parts[key]}
            </span>
          ))}
        </div>
      </div>
      <div className="space-y-1">
        {rows.slice(0, limit).map(({ id, name, totals }) => {
          const bot = name ?? labels.origins.unassigned
          const current = selection?.botId === id
          return (
            <div
              key={id ?? 'unknown'}
              data-current={current}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 rounded-md px-2 py-1.5 data-[current=true]:bg-accent @lg:grid-cols-[8rem_minmax(0,1fr)_8.5rem]"
            >
              <Button
                type="button"
                variant="ghost-inset"
                size="menu-row"
                className="min-w-0"
                aria-pressed={current && !selection?.part}
                onClick={() => onSelect(current && !selection?.part ? null : { botId: id })}
              >
                <span className="truncate">{bot}</span>
              </Button>
              <div className="col-span-2 row-start-2 flex h-5 min-w-0 overflow-hidden rounded-sm bg-muted/60 @lg:col-span-1 @lg:col-start-2 @lg:row-start-1">
                {USAGE_PARTS.map((part) => {
                  const amount = totals.mix[part]
                  if (!amount) {
                    return null
                  }
                  const label = [bot, labels.parts[part], amount.toLocaleString(locale)].join(' · ')
                  const active = current && selection?.part === part
                  return (
                    <Tooltip key={part}>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          aria-label={label}
                          aria-pressed={active}
                          className={cn(
                            'h-full min-w-px cursor-pointer hover:brightness-110 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none',
                            COLORS[part],
                            active && 'ring-2 ring-inset ring-foreground'
                          )}
                          style={{ width: `${(100 * amount) / max}%` }}
                          onClick={() => onSelect(active ? null : { botId: id, part })}
                        />
                      </TooltipTrigger>
                      <TooltipContent side="top" sideOffset={4}>
                        {label}
                      </TooltipContent>
                    </Tooltip>
                  )
                })}
              </div>
              <div className="flex justify-end gap-3 text-xs tabular-nums">
                <span>{tokenCount(totals, locale)}</span>
                <span className="min-w-14 text-right text-muted-foreground">
                  {usageCost(totals, locale)}
                </span>
              </div>
            </div>
          )
        })}
      </div>
      {rows.length > limit && (
        <Button variant="ghost" size="sm" onClick={() => setLimit(limit + 8)}>
          {labels.more}
        </Button>
      )}
    </div>
  )
}
