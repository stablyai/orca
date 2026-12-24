import type React from 'react'
import { useState } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import { MonthCalendar } from '@/components/ui/month-calendar'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import {
  localTodayAsUtcMidnightMs,
  ROADMAP_DAY_MS
} from '../../../../../shared/github/projects/project-roadmap-timeline'
import type { CalendarNavigation } from './ProjectCalendar'

export function CalendarControls({
  navigation,
  onNavigate,
  selectedDate,
  todayDate,
  caption,
  undated
}: {
  navigation: CalendarNavigation
  onNavigate: (value: CalendarNavigation) => void
  selectedDate: Date
  todayDate: Date
  caption: string
  undated: number
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const { mode, anchorDay } = navigation
  const previous =
    mode === 'month'
      ? t('ui.monthCalendar.previous', 'Previous month')
      : t('projectViews.calendar.previousWeek', 'Previous week')
  const next =
    mode === 'month'
      ? t('ui.monthCalendar.next', 'Next month')
      : t('projectViews.calendar.nextWeek', 'Next week')
  const jump = t('projectViews.calendar.jump', 'Go to date')
  const move = (delta: number): void => {
    if (mode === 'week') {
      onNavigate({ mode, anchorDay: anchorDay + delta * 7 * ROADMAP_DAY_MS })
      return
    }
    const anchor = new Date(anchorDay)
    const year = anchor.getUTCFullYear()
    const month = anchor.getUTCMonth() + delta
    const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
    onNavigate({ mode, anchorDay: Date.UTC(year, month, Math.min(last, anchor.getUTCDate())) })
  }
  return (
    <div className="flex min-w-0 flex-none flex-wrap items-center gap-2 border-b border-border/60 px-3 py-1.5">
      <Button
        type="button"
        data-calendar-today=""
        variant="outline"
        size="toolbar"
        onClick={() => onNavigate({ mode, anchorDay: localTodayAsUtcMidnightMs() })}
      >
        {t('auto.components.github.project.ProjectRoadmap.86eebd6020', 'Today')}
      </Button>
      <div className="flex items-center">
        {[-1, 1].map((delta) => {
          const label = delta < 0 ? previous : next
          return (
            <Tooltip key={delta}>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-toolbar"
                  aria-label={label}
                  onClick={() => move(delta)}
                >
                  {delta < 0 ? <ChevronLeft /> : <ChevronRight />}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {label}
              </TooltipContent>
            </Tooltip>
          )
        })}
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button type="button" data-calendar-jump="" variant="ghost" size="toolbar">
              <span className="sr-only">{jump}</span>
              <span aria-live="polite">{caption}</span>
              <ChevronDown className="size-3.5" />
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            aria-label={jump}
            scrollable
            className="w-72"
            onOpenAutoFocus={(event) => event.preventDefault()}
          >
            <MonthCalendar
              autoFocus
              compactOnShortScreens
              selected={selectedDate}
              today={todayDate}
              onSelect={(day) => {
                setOpen(false)
                onNavigate({
                  mode,
                  anchorDay: Date.UTC(day.getFullYear(), day.getMonth(), day.getDate())
                })
              }}
            />
          </PopoverContent>
        </Popover>
      </div>
      {undated > 0 ? (
        <span className="text-2xs text-muted-foreground">
          {t(
            'auto.components.github.project.ProjectRoadmap.6a088a5da1',
            '{{value0}} without dates',
            {
              value0: undated
            }
          )}
        </span>
      ) : null}
      <ToggleGroup
        type="single"
        variant="segmented-pill"
        className="ml-auto"
        aria-label={t('projectViews.calendar.mode', 'Calendar view')}
        value={mode}
        onValueChange={(value) => {
          if (value === 'week' || value === 'month') {
            onNavigate({ mode: value, anchorDay })
          }
        }}
      >
        <ToggleGroupItem value="month" data-calendar-view="month">
          {t('auto.components.github.project.ProjectRoadmap.6405e036e0', 'Month')}
        </ToggleGroupItem>
        <ToggleGroupItem value="week" data-calendar-view="week">
          {t('projectViews.calendar.week', 'Week')}
        </ToggleGroupItem>
      </ToggleGroup>
    </div>
  )
}
