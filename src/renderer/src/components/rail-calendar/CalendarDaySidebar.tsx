import React, { useState } from 'react'
import { Bot, CalendarClock, Check, Plus } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { CalendarBotEntry } from './calendar-bot-sources'
import { getCalendarDayMeta } from './calendar-lunar-holidays'
import {
  parseDateKey,
  type CalendarSourceFilter,
  type CalendarTodoItem
} from './calendar-todo-model'

type CalendarDaySidebarProps = {
  selectedDate: string
  intlLocale: string
  locale: 'zh' | 'en'
  sourceFilter: CalendarSourceFilter
  selectedItemId: string | null
  todos: readonly CalendarTodoItem[]
  botEntries: readonly CalendarBotEntry[]
  botLoadError?: boolean
  onRetryBots?: () => void
  onSelectItem: (id: string) => void
  onToggleComplete: (id: string) => void
  onQuickAdd: (title: string) => boolean
}

function CalendarSidebarTodoRow({
  todo,
  active,
  defaultSelf,
  onSelectItem,
  onToggleComplete
}: {
  todo: CalendarTodoItem
  active: boolean
  defaultSelf: string
  onSelectItem: (id: string) => void
  onToggleComplete: (id: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const handler = todo.handler || defaultSelf
  return (
    <div
      role="button"
      tabIndex={0}
      data-testid={`calendar-side-item-${todo.id}`}
      data-active={active ? 'true' : undefined}
      onClick={() => onSelectItem(todo.id)}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) {
          return
        }
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onSelectItem(todo.id)
        }
      }}
      className={cn(
        'flex cursor-pointer items-start gap-2 rounded-md border px-2 py-1.5 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-cal-selected-ring',
        active
          ? 'border-cal-selected-ring bg-cal-selected-bg'
          : 'border-transparent bg-cal-surface hover:border-cal-border hover:bg-cal-selected-bg'
      )}
    >
      <button
        type="button"
        aria-label={t('railCalendar.actions.toggleComplete', 'Toggle complete')}
        aria-pressed={todo.completed}
        onClick={(event) => {
          event.stopPropagation()
          onToggleComplete(todo.id)
        }}
        className={cn(
          'mt-0.5 inline-flex size-3.5 shrink-0 items-center justify-center rounded-xs border transition-colors',
          todo.completed
            ? 'border-cal-accent bg-cal-accent text-cal-accent-fg'
            : 'border-cal-chip-border bg-cal-surface hover:border-cal-accent'
        )}
      >
        {todo.completed ? <Check className="size-2.5" strokeWidth={2.5} /> : null}
      </button>

      <div className="min-w-0 flex-1">
        <div
          className={cn(
            'truncate text-xs font-medium text-cal-text',
            todo.completed && 'text-cal-text-sub line-through'
          )}
        >
          {todo.title}
        </div>
        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-3xs text-cal-text-sub">
          <span
            className={cn(
              'inline-block size-1.5 shrink-0 rounded-full',
              todo.priority === 'high'
                ? 'bg-cal-high-border'
                : todo.priority === 'medium'
                  ? 'bg-cal-accent'
                  : 'bg-cal-text-sub/60'
            )}
          />
          <span className="tabular-nums">
            {todo.reminderTime ?? t('railCalendar.allDay', 'All day')}
          </span>
          <span className="truncate">
            · {t('railCalendar.sideHandler', 'Assignee: {{name}}', { name: handler })}
          </span>
        </div>
      </div>
    </div>
  )
}

function CalendarSidebarBotRow({
  entry,
  active,
  onSelectItem
}: {
  entry: CalendarBotEntry
  active: boolean
  onSelectItem: (id: string) => void
}): React.JSX.Element {
  return (
    <div
      role="button"
      tabIndex={0}
      data-testid={`calendar-side-item-${entry.id}`}
      data-active={active ? 'true' : undefined}
      onClick={() => onSelectItem(entry.id)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onSelectItem(entry.id)
        }
      }}
      className={cn(
        'flex cursor-pointer items-start gap-2 rounded-md border px-2 py-1.5 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-cal-selected-ring',
        active
          ? 'border-cal-selected-ring bg-cal-selected-bg'
          : 'border-transparent bg-cal-surface hover:border-cal-border hover:bg-cal-selected-bg'
      )}
    >
      {entry.kind === 'automation' ? (
        <CalendarClock className="mt-0.5 size-3.5 shrink-0 text-cal-bot-fg" />
      ) : (
        <Bot className="mt-0.5 size-3.5 shrink-0 text-cal-bot-fg" />
      )}

      <div className="min-w-0 flex-1">
        <div className="truncate text-xs font-medium text-cal-text">{entry.title}</div>
        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-3xs text-cal-text-sub">
          {entry.timeLabel ? <span className="tabular-nums">{entry.timeLabel}</span> : null}
          <span className="truncate">· {entry.botName}</span>
        </div>
      </div>
    </div>
  )
}

export function CalendarDaySidebar({
  selectedDate,
  intlLocale,
  locale,
  sourceFilter,
  selectedItemId,
  todos,
  botEntries,
  botLoadError = false,
  onRetryBots,
  onSelectItem,
  onToggleComplete,
  onQuickAdd
}: CalendarDaySidebarProps): React.JSX.Element {
  const t = useTranslate()
  const [quickTitle, setQuickTitle] = useState('')
  const dayMeta = locale === 'zh' ? getCalendarDayMeta(selectedDate) : null
  const parsedDate = parseDateKey(selectedDate)
  const defaultSelf = t('railCalendar.defaultPerson', 'Self')

  const dayHeading = (() => {
    if (!parsedDate) {
      return selectedDate
    }
    if (locale === 'zh') {
      const weekday = new Intl.DateTimeFormat('zh-CN', { weekday: 'short' }).format(parsedDate)
      return `${parsedDate.getMonth() + 1}月${parsedDate.getDate()}日 ${weekday}`
    }
    return new Intl.DateTimeFormat(intlLocale, {
      month: 'short',
      day: 'numeric',
      weekday: 'short'
    }).format(parsedDate)
  })()

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const trimmed = quickTitle.trim()
    if (!trimmed) {
      return
    }
    if (onQuickAdd(trimmed)) {
      setQuickTitle('')
    }
  }

  return (
    <aside
      data-testid="calendar-day-sidebar"
      className="flex w-full shrink-0 flex-col gap-2.5 overflow-hidden border-t border-cal-border bg-cal-surface-soft p-3 @[760px]/calendar-body:w-[288px] @[760px]/calendar-body:border-t-0 @[760px]/calendar-body:border-l"
    >
      <div className="flex shrink-0 items-baseline justify-between gap-2 border-b border-cal-border pb-2">
        <span className="text-sm font-semibold text-cal-text">{dayHeading}</span>
        {dayMeta?.cellLabel ? (
          <span
            className={cn(
              'truncate text-2xs font-medium',
              dayMeta.cellLabelKind === 'festival'
                ? 'text-cal-fest'
                : dayMeta.cellLabelKind === 'term'
                  ? 'text-cal-term'
                  : 'text-cal-text-sub'
            )}
          >
            {t('railCalendar.lunarPrefix', 'Lunar {{label}}', { label: dayMeta.cellLabel })}
          </span>
        ) : null}
      </div>

      {sourceFilter !== 'bot' ? (
        <form
          onSubmit={handleSubmit}
          className="flex shrink-0 items-center gap-1.5 rounded-md border border-cal-border bg-cal-surface px-2.5 py-1.5 focus-within:border-cal-selected-ring focus-within:ring-2 focus-within:ring-cal-selected-ring/30"
        >
          <Plus className="size-3.5 shrink-0 text-cal-text-sub" />
          <input
            type="text"
            data-testid="calendar-quick-add-input"
            value={quickTitle}
            onChange={(event) => setQuickTitle(event.target.value)}
            placeholder={t('railCalendar.quickAddPlaceholder', 'Add a to-do for this day...')}
            className="min-w-0 flex-1 bg-transparent text-xs text-cal-text placeholder:text-cal-text-sub focus:outline-none"
          />
        </form>
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto scrollbar-sleek">
        {sourceFilter !== 'bot' ? (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-2xs font-semibold text-cal-text-sub">
              <span>{t('railCalendar.section.personal', 'Personal to-dos')}</span>
              <span className="tabular-nums">{todos.length}</span>
            </div>

            {todos.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                {todos.map((todo) => (
                  <CalendarSidebarTodoRow
                    key={todo.id}
                    todo={todo}
                    active={todo.id === selectedItemId}
                    defaultSelf={defaultSelf}
                    onSelectItem={onSelectItem}
                    onToggleComplete={onToggleComplete}
                  />
                ))}
              </div>
            ) : (
              <div className="px-1 py-1 text-2xs text-cal-text-sub">
                {t('railCalendar.empty.personal', 'No personal to-dos for this day')}
              </div>
            )}
          </div>
        ) : null}

        {sourceFilter !== 'personal' ? (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-2xs font-semibold text-cal-text-sub">
              <span>{t('railCalendar.section.bot', 'Bot summary')}</span>
              <span className="tabular-nums">{botEntries.length}</span>
            </div>

            {botLoadError ? (
              <div
                role="alert"
                className="flex items-center justify-between gap-2 rounded-md border border-cal-border bg-cal-surface px-2 py-1.5 text-2xs text-cal-text-sub"
              >
                <span className="min-w-0 truncate">
                  {t(
                    'railCalendar.errors.botLoadFailed',
                    'Could not load some Bot items or schedules.'
                  )}
                </span>
                {onRetryBots ? (
                  <button
                    type="button"
                    onClick={onRetryBots}
                    className="shrink-0 font-medium text-cal-accent hover:underline"
                  >
                    {t('railCalendar.actions.retry', 'Retry')}
                  </button>
                ) : null}
              </div>
            ) : null}

            {botEntries.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                {botEntries.map((entry) => (
                  <CalendarSidebarBotRow
                    key={entry.id}
                    entry={entry}
                    active={entry.id === selectedItemId}
                    onSelectItem={onSelectItem}
                  />
                ))}
              </div>
            ) : !botLoadError ? (
              <div className="px-1 py-1 text-2xs text-cal-text-sub">
                {t('railCalendar.empty.bot', 'No Bot items for this day')}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </aside>
  )
}
