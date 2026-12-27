import React from 'react'
import { ChevronRight, Plus } from 'lucide-react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { CalendarDetailExpandedBody, CalendarDetailMetaRows } from './CalendarDetailCard'
import { CalendarDetailHandleBar } from './CalendarDetailHandleBar'
import type { CalendarBotEntry } from './calendar-bot-sources'
import { getCalendarDayMeta } from './calendar-lunar-holidays'
import { parseDateKey, type CalendarTodoItem } from './calendar-todo-model'
import { parseDetailNotes, type CalendarDetailStage } from './calendar-two-stage-state'
import type { WeatherCity, WeatherDayForecast } from './calendar-weather'
import type { SelectedCalendarDetail } from './use-rail-calendar-state'

type CalendarDetailDockProps = {
  selectedDate: string
  intlLocale: string
  locale: 'zh' | 'en'
  detailStage: CalendarDetailStage
  detail: SelectedCalendarDetail
  weatherCity: WeatherCity | null
  dayWeather: WeatherDayForecast | undefined
  onExpandDetail: () => void
  onCollapseDetail: () => void
  onCreateTodo: () => void
  onToggleComplete: (id: string) => void
  onEditTodo: (todo: CalendarTodoItem) => void
  onDeleteTodo: (id: string) => void
  canOpenBotTarget: (entry: CalendarBotEntry) => boolean
  onOpenBotTarget: (entry: CalendarBotEntry) => void
}

const ACTION_BTN_CLASS =
  'inline-flex h-6 items-center gap-1 rounded-md border border-cal-border bg-cal-surface px-2 text-2xs font-medium text-cal-text transition-colors hover:border-cal-selected-ring hover:bg-cal-selected-bg hover:text-cal-accent focus-visible:ring-2 focus-visible:ring-cal-selected-ring focus-visible:outline-none'

function formatDetailDate(selectedDate: string, intlLocale: string, locale: 'zh' | 'en'): string {
  const parsedDate = parseDateKey(selectedDate)
  if (!parsedDate) {
    return selectedDate
  }
  if (locale === 'zh') {
    const weekday = new Intl.DateTimeFormat('zh-CN', { weekday: 'short' }).format(parsedDate)
    return `${parsedDate.getFullYear()}年${parsedDate.getMonth() + 1}月${parsedDate.getDate()}日 ${weekday}`
  }
  return new Intl.DateTimeFormat(intlLocale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    weekday: 'short'
  }).format(parsedDate)
}

function getDetailTypeLabel(detail: SelectedCalendarDetail, t: Translate): string | null {
  if (!detail) {
    return null
  }
  if (detail.kind === 'todo') {
    return detail.todo.completed
      ? t('railCalendar.detail.statusDone', 'Completed')
      : t('railCalendar.detail.kindPersonal', 'Personal to-do')
  }
  return detail.entry.kind === 'automation'
    ? t('railCalendar.botKind.automation', 'Scheduled task')
    : t('railCalendar.botKind.item', 'Bot item')
}

function getReminderSummary(detail: SelectedCalendarDetail, t: Translate): string {
  if (!detail) {
    return t('railCalendar.detail.noReminder', 'Not set')
  }
  if (detail.kind === 'todo') {
    return detail.todo.reminderTime
      ? t('railCalendar.detail.todoReminder', '{{time}} local desktop notification (0 tokens)', {
          time: detail.todo.reminderTime
        })
      : t('railCalendar.detail.noReminder', 'Not set')
  }
  if (detail.entry.kind === 'automation') {
    return detail.entry.timeLabel
      ? t('railCalendar.detail.botAutoReminder', 'Runs automatically at {{time}}', {
          time: detail.entry.timeLabel
        })
      : t('railCalendar.detail.botAutoDefault', 'Managed by Orca automation schedule')
  }
  return t('railCalendar.detail.botItemSync', 'Live read-only sync from Bot items')
}

function getAttributeSummary(detail: SelectedCalendarDetail, t: Translate): string {
  if (!detail) {
    return ''
  }
  if (detail.kind === 'bot') {
    return t('railCalendar.detail.readOnlySync', 'Read-only sync')
  }
  if (detail.todo.priority === 'high') {
    return t('railCalendar.priority.high', 'High priority')
  }
  if (detail.todo.priority === 'medium') {
    return t('railCalendar.priority.medium', 'Medium priority')
  }
  return t('railCalendar.priority.low', 'Low priority')
}

function CalendarDetailHeader({
  detail,
  typeLabel,
  onCreateTodo,
  onToggleComplete,
  onEditTodo,
  onDeleteTodo,
  canOpenBotTarget,
  onOpenBotTarget
}: {
  detail: SelectedCalendarDetail
  typeLabel: string | null
  onCreateTodo: () => void
  onToggleComplete: (id: string) => void
  onEditTodo: (todo: CalendarTodoItem) => void
  onDeleteTodo: (id: string) => void
  canOpenBotTarget: (entry: CalendarBotEntry) => boolean
  onOpenBotTarget: (entry: CalendarBotEntry) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex shrink-0 items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-2">
        <h2 className="text-[13px] font-semibold text-cal-text">
          {t('railCalendar.detail.heading', 'Item details')}
        </h2>
        {typeLabel ? (
          <span
            className={cn(
              'rounded px-1.5 py-0.5 text-3xs font-medium',
              detail?.kind === 'bot'
                ? 'bg-cal-bot-bg text-cal-bot-fg'
                : 'bg-cal-todo-bg text-cal-todo-fg'
            )}
          >
            {typeLabel}
          </span>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {detail?.kind === 'todo' ? (
          <>
            <button
              type="button"
              className={ACTION_BTN_CLASS}
              onClick={() => onToggleComplete(detail.todo.id)}
            >
              {detail.todo.completed
                ? t('railCalendar.detail.markOpen', 'Mark open')
                : t('railCalendar.detail.markDone', 'Mark done')}
            </button>
            <button
              type="button"
              className={ACTION_BTN_CLASS}
              data-testid="calendar-detail-edit-btn"
              onClick={() => onEditTodo(detail.todo)}
            >
              {t('railCalendar.actions.edit', 'Edit')}
            </button>
            <button
              type="button"
              className={ACTION_BTN_CLASS}
              data-testid="calendar-detail-delete-btn"
              onClick={() => onDeleteTodo(detail.todo.id)}
            >
              {t('railCalendar.actions.delete', 'Delete')}
            </button>
          </>
        ) : detail?.kind === 'bot' ? (
          canOpenBotTarget(detail.entry) ? (
            <button
              type="button"
              className={ACTION_BTN_CLASS}
              onClick={() => onOpenBotTarget(detail.entry)}
            >
              <span>{t('railCalendar.detail.openTarget', 'Open')}</span>
              <ChevronRight className="size-3" />
            </button>
          ) : null
        ) : (
          <button type="button" className={ACTION_BTN_CLASS} onClick={onCreateTodo}>
            <Plus className="size-3" />
            <span>{t('railCalendar.newTodo', 'New to-do')}</span>
          </button>
        )}
      </div>
    </div>
  )
}

export function CalendarDetailDock({
  selectedDate,
  intlLocale,
  locale,
  detailStage,
  detail,
  weatherCity,
  dayWeather,
  onExpandDetail,
  onCollapseDetail,
  onCreateTodo,
  onToggleComplete,
  onEditTodo,
  onDeleteTodo,
  canOpenBotTarget,
  onOpenBotTarget
}: CalendarDetailDockProps): React.JSX.Element {
  const t = useTranslate()
  const expanded = detailStage === 'expanded'
  const collapsed = detailStage === 'collapsed'
  const dayMeta = locale === 'zh' ? getCalendarDayMeta(selectedDate) : null
  const defaultSelf = t('railCalendar.defaultPerson', 'Self')

  const itemTime =
    detail?.kind === 'todo'
      ? detail.todo.reminderTime
      : detail?.kind === 'bot'
        ? detail.entry.timeLabel
        : null

  const holidayText =
    dayMeta?.holidayBadge === 'rest'
      ? t('railCalendar.detail.holidayRest', 'Statutory holiday')
      : dayMeta?.holidayBadge === 'work'
        ? t('railCalendar.detail.holidayWork', 'Adjusted workday')
        : null

  const dateLine = [
    formatDetailDate(selectedDate, intlLocale, locale),
    dayMeta?.fullLunarLabel
      ? t('railCalendar.lunarPrefix', 'Lunar {{label}}', { label: dayMeta.fullLunarLabel })
      : null,
    holidayText,
    itemTime
  ]
    .filter((part): part is string => Boolean(part))
    .join(' · ')

  const rawNotes =
    detail?.kind === 'todo' ? detail.todo.notes : detail?.kind === 'bot' ? detail.entry.summary : ''
  const parsedNotes = parseDetailNotes(rawNotes)

  const assignerLabel =
    detail?.kind === 'todo'
      ? detail.todo.assigner || defaultSelf
      : detail?.kind === 'bot'
        ? defaultSelf
        : '—'
  const handlerLabel =
    detail?.kind === 'todo'
      ? detail.todo.handler || defaultSelf
      : detail?.kind === 'bot'
        ? detail.entry.botName
        : '—'

  return (
    <div
      data-testid="calendar-detail-container"
      data-stage={detailStage}
      className={cn('flex flex-col bg-cal-canvas', collapsed ? 'shrink-0' : 'min-h-0 flex-1')}
    >
      <CalendarDetailHandleBar
        detailStage={detailStage}
        onExpandDetail={onExpandDetail}
        onCollapseDetail={onCollapseDetail}
      />

      <section
        data-testid="calendar-detail-dock"
        data-stage={detailStage}
        data-expanded={expanded ? 'true' : 'false'}
        aria-hidden={collapsed || undefined}
        inert={collapsed || undefined}
        className={cn(
          'grid transition-[grid-template-rows,opacity] duration-200 ease-out',
          collapsed
            ? 'pointer-events-none grid-rows-[0fr] opacity-0'
            : 'min-h-0 flex-1 grid-rows-[1fr] opacity-100'
        )}
      >
        <div
          className={cn(
            'flex min-h-0 flex-col gap-2.5 overflow-hidden',
            collapsed ? 'p-0' : 'px-4 pt-1 pb-4'
          )}
        >
          <CalendarDetailHeader
            detail={detail}
            typeLabel={getDetailTypeLabel(detail, t)}
            onCreateTodo={onCreateTodo}
            onToggleComplete={onToggleComplete}
            onEditTodo={onEditTodo}
            onDeleteTodo={onDeleteTodo}
            canOpenBotTarget={canOpenBotTarget}
            onOpenBotTarget={onOpenBotTarget}
          />

          <div
            data-testid="calendar-detail-card"
            className={cn(
              'flex min-h-0 flex-col rounded-lg border border-cal-border text-xs transition-colors',
              expanded
                ? 'flex-1 gap-3.5 overflow-y-auto bg-cal-surface px-4.5 py-4 scrollbar-sleek'
                : 'gap-2.5 overflow-y-auto bg-cal-surface-soft px-4 py-3 scrollbar-sleek'
            )}
          >
            <CalendarDetailMetaRows
              locale={locale}
              expanded={expanded}
              dateLine={dateLine}
              weatherCity={weatherCity}
              dayWeather={dayWeather}
              detail={detail}
              summaryText={parsedNotes.summary}
              assignerLabel={assignerLabel}
              handlerLabel={handlerLabel}
            />

            {expanded && detail ? (
              <CalendarDetailExpandedBody
                points={parsedNotes.points}
                reminderSummary={getReminderSummary(detail, t)}
                attributeSummary={getAttributeSummary(detail, t)}
              />
            ) : null}
          </div>
        </div>
      </section>
    </div>
  )
}
