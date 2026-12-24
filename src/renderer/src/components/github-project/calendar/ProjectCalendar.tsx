import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { CalendarControls } from './CalendarControls'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { VisibleProjectTable } from '../view/project-row-filtering'
import type { GitHubProjectRow } from '../../../../../shared/github/projects/project-types'
import {
  getRoadmapSpan,
  localTodayAsUtcMidnightMs,
  resolveRoadmapDateSource,
  ROADMAP_DAY_MS,
  type RoadmapSpan
} from '../../../../../shared/github/projects/project-roadmap-timeline'
import { layoutCalendarWeeks } from './project-calendar-layout'

export type CalendarNavigation = { mode: 'month' | 'week'; anchorDay: number }

type Props = {
  table: VisibleProjectTable
  onOpenDialog: (row: GitHubProjectRow, origin: HTMLElement) => void
  restoreOverflow?: { day: number; itemId: string; onRestored: () => void }
  navigation: CalendarNavigation
  onNavigate: (value: CalendarNavigation) => void
}

type CalendarItem = RoadmapSpan & { row: GitHubProjectRow }

const COLUMNS = Array.from({ length: 7 }, (_, index) => index)
const MONTH: Intl.DateTimeFormatOptions = { month: 'long', year: 'numeric', timeZone: 'UTC' }
const RANGE: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeZone: 'UTC' }
const FULL_DATE: Intl.DateTimeFormatOptions = { dateStyle: 'full', timeZone: 'UTC' }
const WEEKDAY: Intl.DateTimeFormatOptions = { weekday: 'short', timeZone: 'UTC' }
const DAY: Intl.DateTimeFormatOptions = { day: 'numeric', timeZone: 'UTC' }
const MONTH_DAY: Intl.DateTimeFormatOptions = { ...DAY, month: 'short' }

function localDate(day: number): Date {
  const date = new Date(day)
  return new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
}

function useToday(): number {
  const [today, setToday] = useState(localTodayAsUtcMidnightMs)
  useEffect(() => {
    // The next local midnight can be 23 or 25 hours away.
    const midnight = localDate(today + ROADMAP_DAY_MS)
    const timer = setTimeout(
      () => setToday(localTodayAsUtcMidnightMs()),
      midnight.getTime() - Date.now() + 1000
    )
    return () => clearTimeout(timer)
  }, [today])
  return today
}

export default function ProjectCalendar({
  table,
  onOpenDialog,
  restoreOverflow,
  navigation,
  onNavigate
}: Props): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const today = useToday()
  const { mode, anchorDay } = navigation
  const anchor = new Date(anchorDay)
  const year = anchor.getUTCFullYear()
  const month = anchor.getUTCMonth()
  const start = mode === 'month' ? Date.UTC(year, month, 1) : anchorDay
  const firstMonday = start - ((new Date(start).getUTCDay() + 6) % 7) * ROADMAP_DAY_MS
  const endMs = mode === 'month' ? Date.UTC(year, month + 1, 1) : firstMonday + 7 * ROADMAP_DAY_MS
  const trackLimit = mode === 'month' ? 3 : 12
  const caption =
    mode === 'month'
      ? uiDateTimeFormat(MONTH, locale).format(anchorDay)
      : uiDateTimeFormat(RANGE, locale).formatRange(firstMonday, endMs - ROADMAP_DAY_MS)
  const weekday = uiDateTimeFormat(WEEKDAY, locale)
  const dayNumber = uiDateTimeFormat(DAY, locale)
  const monthDay = uiDateTimeFormat(MONTH_DAY, locale)
  const fullDate = uiDateTimeFormat(FULL_DATE, locale)

  const items = useMemo(() => {
    const source = resolveRoadmapDateSource(table.selectedView, table.rows)
    const scheduled: CalendarItem[] = []
    if (source) {
      for (const row of table.rows) {
        const span = getRoadmapSpan(row, source)
        if (span) {
          scheduled.push({ row, ...span })
        }
      }
    }
    return scheduled
  }, [table.selectedView, table.rows])
  const weeks = useMemo(
    () => layoutCalendarWeeks(items, { firstMonday, endMs, trackLimit }),
    [items, firstMonday, endMs, trackLimit]
  )
  const undated = table.rows.length - items.length
  const selected = useRef<HTMLTimeElement>(null)
  useLayoutEffect(() => {
    selected.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [navigation])

  return (
    <div
      data-project-calendar=""
      data-calendar-mode={mode}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <CalendarControls
        navigation={navigation}
        onNavigate={onNavigate}
        selectedDate={localDate(anchorDay)}
        todayDate={localDate(today)}
        caption={caption}
        undated={undated}
      />
      {items.length === 0 ? (
        <p role="status" className="m-auto p-6 text-center text-sm text-muted-foreground">
          {t(
            'projectViews.calendar.noDates',
            'No items have dates. Add a date or iteration in GitHub to schedule an item.'
          )}
        </p>
      ) : (
        <>
          {weeks.every((week) => week.segments.length === 0) ? (
            <p
              role="status"
              className="border-b border-border/50 bg-muted/30 px-3 py-1.5 text-xs text-muted-foreground"
            >
              {t('projectViews.calendar.emptyRange', 'No items scheduled for these dates.')}
            </p>
          ) : null}
          <div className="min-h-0 min-w-0 flex-1 scroll-pt-7 overflow-auto scrollbar-sleek">
            <div className="flex min-h-full min-w-[42rem] flex-col">
              <div
                aria-hidden
                className="sticky top-0 z-10 grid h-7 shrink-0 grid-cols-7 items-center border-b bg-background text-2xs font-medium text-muted-foreground"
              >
                {COLUMNS.map((column) => (
                  <span key={column} className="px-2">
                    {weekday.format(firstMonday + column * ROADMAP_DAY_MS)}
                  </span>
                ))}
              </div>
              {weeks.map((week) => (
                <div
                  key={week.startMs}
                  data-calendar-week={week.startMs}
                  className="relative grid min-h-24 flex-auto grid-cols-7 auto-rows-[1.5rem] content-start gap-y-0.5 border-b border-border/60 pt-7 pb-1"
                >
                  <div className="absolute inset-0 grid grid-cols-7 divide-x divide-border/60">
                    {COLUMNS.map((column) => {
                      const day = week.startMs + column * ROADMAP_DAY_MS
                      const date = new Date(day)
                      const outside = mode === 'month' && (day < start || day >= endMs)
                      return (
                        <div
                          key={day}
                          className={cn(
                            'px-1 pt-0.5',
                            outside && 'bg-muted/30 text-muted-foreground'
                          )}
                        >
                          <time
                            data-calendar-day={day}
                            ref={day === anchorDay ? selected : undefined}
                            data-current={day === anchorDay && day !== today ? 'true' : undefined}
                            dateTime={date.toISOString().slice(0, 10)}
                            aria-current={day === today ? 'date' : undefined}
                            className="inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-xs tabular-nums aria-[current=date]:bg-foreground aria-[current=date]:font-medium aria-[current=date]:text-background data-[current=true]:bg-accent data-[current=true]:text-accent-foreground"
                          >
                            <span className="sr-only">{fullDate.format(day)}</span>
                            <span aria-hidden>
                              {(date.getUTCDate() === 1 ? monthDay : dayNumber).format(day)}
                            </span>
                          </time>
                        </div>
                      )
                    })}
                  </div>
                  {week.segments.map(({ item, column, days, track }) => (
                    <CalendarTask
                      key={item.row.id}
                      item={item}
                      onOpenDialog={onOpenDialog}
                      position={{ gridColumn: `${column + 1} / span ${days}`, gridRow: track + 1 }}
                    />
                  ))}
                  {week.overflow.map((hidden, column) => {
                    if (!hidden.length) {
                      return null
                    }
                    const day = week.startMs + column * ROADMAP_DAY_MS
                    const label = fullDate.format(day)
                    const restoreId = restoreOverflow?.day === day ? restoreOverflow.itemId : null
                    return (
                      <Popover
                        key={day}
                        defaultOpen={
                          !!restoreId && hidden.some((item) => item.row.id === restoreId)
                        }
                      >
                        <PopoverTrigger asChild>
                          <Button
                            type="button"
                            data-calendar-overflow={day}
                            variant="ghost-muted-inset"
                            size="xs-tight"
                            className="relative mx-1 min-w-0 justify-start"
                            style={{ gridColumn: column + 1, gridRow: trackLimit + 1 }}
                          >
                            <span className="truncate">
                              {t('projectViews.calendar.more', '+{{value0}} more', {
                                value0: hidden.length
                              })}
                            </span>
                            <span className="sr-only">{label}</span>
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent
                          data-calendar-day={day}
                          aria-label={label}
                          onOpenAutoFocus={(event) => {
                            if (restoreId && event.target instanceof HTMLElement) {
                              const target = event.target.querySelector<HTMLElement>(
                                `[data-calendar-item="${CSS.escape(restoreId)}"]`
                              )
                              if (target) {
                                event.preventDefault()
                                target.focus()
                                restoreOverflow?.onRestored()
                              }
                            }
                          }}
                          scrollable
                          className="max-h-80 w-80 max-w-[calc(100vw-1rem)]"
                        >
                          <div className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
                            {label}
                          </div>
                          {hidden.map((item) => (
                            <CalendarTask
                              key={item.row.id}
                              item={item}
                              onOpenDialog={onOpenDialog}
                            />
                          ))}
                        </PopoverContent>
                      </Popover>
                    )
                  })}
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  )
}

function CalendarTask({
  item,
  onOpenDialog,
  position
}: {
  item: CalendarItem
  onOpenDialog: Props['onOpenDialog']
  position?: React.CSSProperties
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const { row } = item
  const restricted = row.itemType === 'REDACTED'
  const interactive = !restricted && row.itemType !== 'DRAFT_ISSUE'
  const title = restricted
    ? t('auto.components.github.project.ProjectRoadmapBar.7d1220d979', 'Restricted item')
    : row.content.title
  const dates = uiDateTimeFormat(RANGE, locale).formatRange(
    item.startMs,
    item.endMs - ROADMAP_DAY_MS
  )
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant={position ? 'secondary' : 'ghost-inset'}
          size="xs"
          data-calendar-item={row.id}
          aria-disabled={!interactive || undefined}
          onClick={interactive ? (event) => onOpenDialog(row, event.currentTarget) : undefined}
          style={position}
          className={cn(
            'relative min-w-0 justify-start text-left',
            position ? 'mx-1' : 'w-full',
            !interactive && 'cursor-default'
          )}
        >
          <span className="truncate">{title}</span>
          <span className="sr-only">{dates}</span>
        </Button>
      </TooltipTrigger>
      <TooltipContent
        side="top"
        sideOffset={4}
        wrap="normal"
        className="max-w-[min(24rem,calc(100vw-1rem))] whitespace-normal [overflow-wrap:anywhere]"
      >
        <div className="font-medium">{title}</div>
        <div>{dates}</div>
      </TooltipContent>
    </Tooltip>
  )
}
