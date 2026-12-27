import React from 'react'
import { ChevronLeft, ChevronRight, Plus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { selectAppRailVisible } from '@/components/app-rail/app-rail-layout'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { CalendarWeatherChip } from './CalendarWeatherChip'
import type { CalendarSourceFilter } from './calendar-todo-model'
import type { CalendarWeatherState } from './use-calendar-weather'

type CalendarTopBarProps = {
  monthTitle: string
  lunarSubtitle: string
  sourceFilter: CalendarSourceFilter
  locale: 'zh' | 'en'
  weather: CalendarWeatherState
  onPrevMonth: () => void
  onNextMonth: () => void
  onJumpToday: () => void
  onChangeSourceFilter: (filter: CalendarSourceFilter) => void
  onNewTodo: () => void
  onClosePage: () => void
}

export function CalendarTopBar({
  monthTitle,
  lunarSubtitle,
  sourceFilter,
  locale,
  weather,
  onPrevMonth,
  onNextMonth,
  onJumpToday,
  onChangeSourceFilter,
  onNewTodo,
  onClosePage
}: CalendarTopBarProps): React.JSX.Element {
  const t = useTranslate()
  const railVisible = useAppStoreFields(['settings', 'appRailIntroStage'], selectAppRailVisible)

  const sourceOptions: { id: CalendarSourceFilter; label: string }[] = [
    { id: 'all', label: t('railCalendar.source.all', 'All') },
    { id: 'personal', label: t('railCalendar.source.personal', 'Personal') },
    { id: 'bot', label: t('railCalendar.source.bot', 'Bot summary') }
  ]

  return (
    <header
      data-testid="calendar-topbar"
      className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-b border-cal-border bg-cal-topbar px-4 py-2.5"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        {!railVisible ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={onClosePage}
                aria-label={t('railCalendar.close', 'Close Calendar & To-Do')}
              >
                <X className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={6}>
              {t('railCalendar.close', 'Close Calendar & To-Do')}
            </TooltipContent>
          </Tooltip>
        ) : null}

        <h1 className="text-[15px] font-semibold tracking-tight text-cal-text">{monthTitle}</h1>
        {lunarSubtitle ? (
          <span className="truncate text-2xs text-cal-text-sub">{lunarSubtitle}</span>
        ) : null}

        <div className="inline-flex items-center overflow-hidden rounded-md border border-cal-border bg-cal-surface">
          <button
            type="button"
            onClick={onPrevMonth}
            aria-label={t('railCalendar.prevMonth', 'Previous month')}
            className="inline-flex h-6 items-center justify-center border-r border-cal-border px-2 text-cal-text transition-colors hover:bg-cal-selected-bg hover:text-cal-accent"
          >
            <ChevronLeft className="size-3.5" />
          </button>
          <button
            type="button"
            data-testid="calendar-today-btn"
            onClick={onJumpToday}
            className="inline-flex h-6 items-center justify-center border-r border-cal-border px-2.5 text-2xs font-medium text-cal-text transition-colors hover:bg-cal-selected-bg hover:text-cal-accent"
          >
            {t('railCalendar.todayButton', 'Today')}
          </button>
          <button
            type="button"
            onClick={onNextMonth}
            aria-label={t('railCalendar.nextMonth', 'Next month')}
            className="inline-flex h-6 items-center justify-center px-2 text-cal-text transition-colors hover:bg-cal-selected-bg hover:text-cal-accent"
          >
            <ChevronRight className="size-3.5" />
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <CalendarWeatherChip
          city={weather.city}
          bundle={weather.bundle}
          locale={locale}
          searching={weather.searching}
          searchNotFound={weather.searchNotFound}
          onSelectCity={weather.selectCity}
          onClearCity={weather.clearCity}
          onSearchCity={weather.searchCity}
        />

        <div
          className="inline-flex items-center gap-0.5 rounded-md bg-cal-seg-bg p-0.5"
          role="tablist"
          aria-label={t('railCalendar.source.ariaLabel', 'Filter by source')}
        >
          {sourceOptions.map((option) => {
            const active = sourceFilter === option.id
            return (
              <button
                key={option.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`calendar-source-${option.id}`}
                onClick={() => onChangeSourceFilter(option.id)}
                className={cn(
                  'rounded px-2 py-1 text-2xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-cal-selected-ring',
                  active
                    ? 'bg-cal-surface font-semibold text-cal-accent shadow-xs'
                    : 'text-cal-text-sub hover:text-cal-text'
                )}
              >
                {option.label}
              </button>
            )
          })}
        </div>

        <button
          type="button"
          onClick={onNewTodo}
          data-testid="calendar-new-todo-btn"
          className="inline-flex h-7 items-center gap-1 rounded-md bg-cal-accent px-2.5 text-2xs font-medium text-cal-accent-fg transition-colors hover:bg-cal-accent-hover focus-visible:ring-2 focus-visible:ring-cal-selected-ring focus-visible:outline-none"
        >
          <Plus className="size-3.5" />
          <span>{t('railCalendar.newTodo', 'New to-do')}</span>
        </button>
      </div>
    </header>
  )
}
