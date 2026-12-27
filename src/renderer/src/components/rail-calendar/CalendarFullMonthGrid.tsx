import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { WeatherIcon } from './CalendarWeatherChip'
import type { CalendarMonthCell } from './calendar-grid'
import { getCalendarDayMeta } from './calendar-lunar-holidays'
import type { WeatherDayForecast } from './calendar-weather'
import type { CalendarDayGridItem } from './use-rail-calendar-state'

type CalendarFullMonthGridProps = {
  monthTitle: string
  locale: 'zh' | 'en'
  cells: readonly CalendarMonthCell[]
  gridItemsByDate: ReadonlyMap<string, CalendarDayGridItem[]>
  weatherByDate: ReadonlyMap<string, WeatherDayForecast>
  collapsed: boolean
  fullHeight: boolean
  onSelectDate: (dateKey: string) => void
}

export function CalendarFullMonthGrid({
  monthTitle,
  locale,
  cells,
  gridItemsByDate,
  weatherByDate,
  collapsed,
  fullHeight,
  onSelectDate
}: CalendarFullMonthGridProps): React.JSX.Element {
  const t = useTranslate()

  const weekdayLabels = [
    t('railCalendar.weekday.mon', 'Mon'),
    t('railCalendar.weekday.tue', 'Tue'),
    t('railCalendar.weekday.wed', 'Wed'),
    t('railCalendar.weekday.thu', 'Thu'),
    t('railCalendar.weekday.fri', 'Fri'),
    t('railCalendar.weekday.sat', 'Sat'),
    t('railCalendar.weekday.sun', 'Sun')
  ]

  const isSixWeekMonth = cells.length > 35
  const maxVisibleEvents = fullHeight ? 4 : 2

  return (
    <div
      data-testid="calendar-month-section"
      data-collapsed={collapsed ? 'true' : 'false'}
      data-full-height={fullHeight ? 'true' : 'false'}
      aria-hidden={collapsed || undefined}
      inert={collapsed || undefined}
      className={cn(
        'grid transition-[grid-template-rows,opacity] duration-200 ease-out',
        fullHeight ? 'min-h-0 flex-1' : 'shrink-0',
        collapsed ? 'pointer-events-none grid-rows-[0fr] opacity-0' : 'grid-rows-[1fr] opacity-100'
      )}
    >
      <div className={cn('min-h-0 overflow-hidden', fullHeight && 'flex h-full flex-col')}>
        <div className="grid shrink-0 grid-cols-7 border-b border-cal-border bg-cal-surface-soft">
          {weekdayLabels.map((label) => (
            <div key={label} className="px-2 py-1.5 text-2xs font-medium text-cal-text-sub">
              {label}
            </div>
          ))}
        </div>

        <div
          className={cn(
            'grid grid-cols-7',
            fullHeight &&
              (isSixWeekMonth ? 'min-h-0 flex-1 grid-rows-6' : 'min-h-0 flex-1 grid-rows-5')
          )}
          role="grid"
          aria-label={monthTitle}
        >
          {cells.map((cell, index) => {
            const meta = locale === 'zh' ? getCalendarDayMeta(cell.dateKey) : null
            const weather = weatherByDate.get(cell.dateKey)
            const dayItems = gridItemsByDate.get(cell.dateKey) ?? []
            const visibleItems = dayItems.slice(0, maxVisibleEvents)
            const colIndex = index % 7
            const isLastColumn = colIndex === 6
            const isWeekend = colIndex === 5 || colIndex === 6
            const dayNumberText =
              !cell.inCurrentMonth && cell.dayOfMonth === 1
                ? locale === 'zh'
                  ? `${cell.month}月1`
                  : `${cell.month}/1`
                : String(cell.dayOfMonth)

            return (
              <button
                key={cell.dateKey}
                type="button"
                data-testid={`calendar-day-${cell.dateKey}`}
                data-selected={cell.isSelected ? 'true' : undefined}
                data-today={cell.isToday ? 'true' : undefined}
                onClick={() => onSelectDate(cell.dateKey)}
                className={cn(
                  'flex min-w-0 flex-col gap-0.5 overflow-hidden border-b border-cal-border px-1.5 py-1.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-cal-selected-ring focus-visible:ring-inset',
                  fullHeight
                    ? 'min-h-[56px] @[760px]/calendar-body:min-h-0'
                    : isSixWeekMonth
                      ? 'min-h-[76px]'
                      : 'min-h-[88px]',
                  !isLastColumn && 'border-r border-cal-border-soft',
                  !cell.inCurrentMonth && 'opacity-58',
                  cell.isSelected
                    ? 'bg-cal-selected-bg ring-[1.5px] ring-cal-selected-ring ring-inset'
                    : isWeekend
                      ? 'bg-cal-weekend hover:bg-cal-selected-bg'
                      : 'bg-cal-surface hover:bg-cal-selected-bg'
                )}
              >
                <div className="flex w-full items-center justify-between gap-1">
                  <span className="inline-flex min-w-0 items-center gap-1">
                    <span
                      className={cn(
                        'inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-xs font-semibold tabular-nums',
                        cell.isToday ? 'bg-cal-accent text-cal-accent-fg' : 'text-cal-text'
                      )}
                    >
                      {dayNumberText}
                    </span>

                    {meta?.holidayBadge === 'rest' ? (
                      <span className="rounded bg-cal-rest-bg px-1 py-0.5 text-[9px] leading-none font-semibold text-cal-rest-fg">
                        {t('railCalendar.holiday.rest', 'Off')}
                      </span>
                    ) : null}

                    {meta?.holidayBadge === 'work' ? (
                      <span className="rounded bg-cal-work-bg px-1 py-0.5 text-[9px] leading-none font-semibold text-cal-work-fg">
                        {t('railCalendar.holiday.work', 'Work')}
                      </span>
                    ) : null}
                  </span>

                  {weather ? (
                    <span className="inline-flex shrink-0 items-center gap-0.5 text-3xs text-cal-text-sub tabular-nums">
                      <WeatherIcon kind={weather.icon} className="size-3" />
                      <span>
                        {t('railCalendar.weather.tempShort', '{{value}}°C', {
                          value: weather.tempMax
                        })}
                      </span>
                    </span>
                  ) : null}
                </div>

                {meta?.cellLabel ? (
                  <div
                    className={cn(
                      'w-full truncate pl-0.5 text-3xs leading-tight',
                      meta.cellLabelKind === 'festival'
                        ? 'font-medium text-cal-fest'
                        : meta.cellLabelKind === 'term'
                          ? 'font-medium text-cal-term'
                          : 'text-cal-text-sub'
                    )}
                  >
                    {meta.cellLabel}
                  </div>
                ) : null}

                {visibleItems.map((item) => {
                  const prefix = item.time ? `${item.time} ` : ''
                  if (item.kind === 'todo') {
                    return (
                      <div
                        key={item.id}
                        className={cn(
                          'w-full truncate rounded-sm border-l-2 px-1.5 py-0.5 text-3xs leading-tight',
                          item.priority === 'high'
                            ? 'border-cal-high-border bg-cal-high-bg text-cal-high-fg'
                            : 'border-cal-todo-border bg-cal-todo-bg text-cal-todo-fg',
                          item.completed && 'line-through opacity-60'
                        )}
                      >
                        {prefix}
                        {item.title}
                      </div>
                    )
                  }
                  return (
                    <div
                      key={item.id}
                      className="w-full truncate rounded-sm border border-dashed border-cal-bot-border bg-cal-bot-bg px-1.5 py-0.5 text-3xs leading-tight text-cal-bot-fg"
                    >
                      {prefix}
                      {item.title}
                    </div>
                  )
                })}
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}
