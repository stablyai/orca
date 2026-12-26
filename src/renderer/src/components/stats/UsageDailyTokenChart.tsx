import { useState } from 'react'
import { Toggle } from '../ui/toggle'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'
import { useMediaQuery } from '@/hooks/use-media-query'
import { useIntlLocale } from '@/i18n/use-translate'
import { formatTokens } from './usage-formatters'

type UsageDailyTokenSeries<T> = {
  key: string
  label: string
  className: string
  value: (entry: T) => number
  tooltipValue?: (entry: T) => number
  // Match by series key even when the included segment is hidden in the legend.
  tooltipIncludes?: string
}

type UsageDailyTokenChartProps<T extends { day: string }> = {
  title: string
  description: string
  tokensLabel: string
  daily: T[]
  // Listed in legend order.
  series: UsageDailyTokenSeries<T>[]
  // Where the first series sits in each bar; keeps each provider's established stack order.
  firstSeriesAt: 'bottom' | 'top'
  // Provider-reported day total, shown while every series is visible.
  total: (entry: T) => number
}

function TokenSegmentTooltip<T extends { day: string }>({
  entry,
  item,
  series,
  value,
  tokensLabel
}: {
  entry: T
  item: UsageDailyTokenSeries<T>
  series: UsageDailyTokenSeries<T>[]
  value: number
  tokensLabel: string
}) {
  const locale = useIntlLocale()
  const total = item.tooltipValue?.(entry) ?? value
  const included =
    total > value && item.tooltipIncludes
      ? series.find((segment) => segment.key === item.tooltipIncludes)
      : undefined

  return (
    <div className="grid max-w-[min(18rem,calc(100vw-3rem))] grid-cols-[minmax(0,1fr)_auto] items-center gap-x-5 gap-y-1.5 text-xs tabular-nums text-popover-foreground">
      <span className="text-muted-foreground">{entry.day}</span>
      <span className="text-right text-muted-foreground">{tokensLabel}</span>
      <span className="flex items-center gap-2 wrap-anywhere">
        <span className={`size-2 shrink-0 rounded-full ${item.className}`} />
        {included ? `${item.label} − ${included.label}` : item.label}
      </span>
      <span className="text-right font-medium">
        {(included ? value : total).toLocaleString(locale)}
      </span>
      {included ? (
        <>
          <span className="flex items-center gap-2 wrap-anywhere">
            <span className={`size-2 shrink-0 rounded-full ${included.className}`} />
            {included.label}
          </span>
          <span className="text-right">{(total - value).toLocaleString(locale)}</span>
          <div className="col-span-2 flex justify-between gap-3 border-t border-border pt-1.5 font-medium">
            <span>{item.label}</span>
            <span>{total.toLocaleString(locale)}</span>
          </div>
        </>
      ) : null}
    </div>
  )
}

export function UsageDailyTokenChart<T extends { day: string }>({
  title,
  description,
  tokensLabel,
  daily,
  series,
  firstSeriesAt,
  total
}: UsageDailyTokenChartProps<T>): React.JSX.Element {
  const intlLocale = useIntlLocale()
  const compact = useMediaQuery('(max-width: 40rem)')
  const [hiddenKeys, setHiddenKeys] = useState<ReadonlySet<string>>(() => new Set())
  const visibleSeries = series.filter((item) => !hiddenKeys.has(item.key))
  const getStackHeight = (entry: T): number =>
    visibleSeries.reduce((sum, item) => sum + item.value(entry), 0)
  const getDayTotal = (entry: T): number =>
    hiddenKeys.size === 0 ? total(entry) : getStackHeight(entry)

  const shownDays = daily.slice(-10)
  const maxDailyTotal = Math.max(1, ...shownDays.map(getStackHeight))

  const toggleSeries = (key: string): void => {
    setHiddenKeys((current) => {
      const next = new Set(current)
      if (!next.delete(key)) {
        next.add(key)
      }
      return next
    })
  }

  return (
    <section className="rounded-lg border border-border/60 bg-card/40 p-4">
      <div className="mb-3">
        <h4 className="text-sm font-semibold text-foreground">{title}</h4>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      <div className="grid h-56 grid-cols-10 items-end gap-3">
        {shownDays.map((entry) => (
          <div key={entry.day} className="flex h-full min-w-0 flex-col justify-end gap-2">
            <span className="text-center text-[11px] text-muted-foreground">
              {formatTokens(getDayTotal(entry), intlLocale)}
            </span>
            <div className="flex min-h-0 flex-1 items-end justify-center">
              <div className="flex h-full w-full max-w-12 overflow-hidden rounded-t-sm bg-muted/60">
                <div
                  className={`flex h-full w-full ${firstSeriesAt === 'bottom' ? 'flex-col-reverse' : 'flex-col justify-end'}`}
                >
                  {visibleSeries.map((item) => {
                    const value = item.value(entry)
                    return value > 0 ? (
                      <Tooltip key={item.key}>
                        <TooltipTrigger asChild>
                          <div
                            className={item.className}
                            style={{ height: `${(value / maxDailyTotal) * 100}%` }}
                          />
                        </TooltipTrigger>
                        <TooltipContent
                          side={compact ? 'top' : 'right'}
                          align={!compact && visibleSeries.length === 1 ? 'end' : 'center'}
                          sideOffset={8}
                          collisionPadding={8}
                          variant="tab-preview"
                          showArrow={false}
                          className="w-auto"
                        >
                          <TokenSegmentTooltip
                            entry={entry}
                            item={item}
                            series={series}
                            value={value}
                            tokensLabel={tokensLabel}
                          />
                        </TooltipContent>
                      </Tooltip>
                    ) : null
                  })}
                </div>
              </div>
            </div>
            <span className="text-center text-[11px] text-muted-foreground">
              {entry.day.slice(5)}
            </span>
          </div>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        {series.map((item) => {
          const isHidden = hiddenKeys.has(item.key)
          return (
            <Toggle
              key={item.key}
              variant="chip"
              size="xs"
              pressed={!isHidden}
              // Keep at least one type shown so the chart never collapses to empty 0 bars.
              disabled={!isHidden && visibleSeries.length === 1}
              onPressedChange={() => toggleSeries(item.key)}
            >
              <span
                className={`size-2 rounded-full ${item.className} ${isHidden ? 'opacity-30' : ''}`}
              />
              {item.label}
            </Toggle>
          )
        })}
      </div>
    </section>
  )
}
