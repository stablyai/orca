import React, { useState } from 'react'
import { toast } from 'sonner'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { RailPage } from '@/components/rail-page/RailPage'
import { CalendarDaySidebar } from './CalendarDaySidebar'
import { CalendarDetailDock } from './CalendarDetailDock'
import { CalendarFullMonthGrid } from './CalendarFullMonthGrid'
import { CalendarTodoDialog } from './CalendarTodoDialog'
import { CalendarTopBar } from './CalendarTopBar'
import { getMonthLunarSubtitle } from './calendar-lunar-holidays'
import type { CalendarTodoItem } from './calendar-todo-model'
import { useCalendarWeather } from './use-calendar-weather'
import { useRailCalendarState } from './use-rail-calendar-state'

export function resolveCalendarLocale(intlLocaleTag: string): {
  intlLocale: string
  locale: 'zh' | 'en'
} {
  const activeLang = intlLocaleTag.trim() || 'en-US'
  const normalized = activeLang.toLowerCase()
  if (normalized.startsWith('zh')) {
    return {
      intlLocale: normalized.includes('hant') || normalized.includes('tw') ? 'zh-TW' : 'zh-CN',
      locale: 'zh'
    }
  }
  return { intlLocale: activeLang, locale: 'en' }
}

export default function RailCalendarPage(): React.JSX.Element {
  const t = useTranslate()
  const intlLocaleTag = useIntlLocale()
  const { intlLocale, locale } = resolveCalendarLocale(intlLocaleTag)
  const fallbackBotLabel = t('railCalendar.defaultBotOwner', 'Orca Automation')
  const defaultSelf = t('railCalendar.defaultPerson', 'Self')

  const state = useRailCalendarState(fallbackBotLabel)
  const weather = useCalendarWeather()

  const [dialogOpen, setDialogOpen] = useState(false)
  const [dialogMode, setDialogMode] = useState<'create' | 'edit'>('create')
  const [editingTodo, setEditingTodo] = useState<CalendarTodoItem | null>(null)

  const monthTitle =
    locale === 'zh'
      ? `${state.year}年${state.monthIndex + 1}月`
      : new Intl.DateTimeFormat(intlLocale, { year: 'numeric', month: 'long' }).format(
          new Date(state.year, state.monthIndex, 1)
        )

  const lunarSubtitle = locale === 'zh' ? getMonthLunarSubtitle(state.year, state.monthIndex) : ''

  const handleOpenCreate = (): void => {
    setDialogMode('create')
    setEditingTodo(null)
    setDialogOpen(true)
  }

  const handleOpenEdit = (todo: CalendarTodoItem): void => {
    setDialogMode('edit')
    setEditingTodo(todo)
    setDialogOpen(true)
  }

  const notifySaveFailure = (): void => {
    toast.error(
      t(
        'railCalendar.errors.saveFailed',
        'Could not save to local storage. Free up browser storage space and try again.'
      )
    )
  }

  const handleQuickAdd = (title: string): boolean => {
    const saved = state.addTodo({
      title,
      date: state.selectedDate,
      reminderTime: null,
      assigner: defaultSelf,
      handler: defaultSelf,
      priority: 'medium',
      notes: ''
    })
    if (!saved) {
      notifySaveFailure()
    }
    return saved
  }

  const handleToggleComplete = (id: string): void => {
    if (!state.toggleComplete(id)) {
      notifySaveFailure()
    }
  }

  const handleDeleteTodo = (id: string): void => {
    if (!state.removeTodo(id)) {
      notifySaveFailure()
    }
  }

  return (
    <RailPage
      data-testid="rail-calendar-page"
      aria-label={t('railCalendar.title', 'Calendar & To-Do')}
      className="cal-sky-surface bg-cal-canvas text-cal-text"
    >
      <CalendarTopBar
        monthTitle={monthTitle}
        lunarSubtitle={lunarSubtitle}
        sourceFilter={state.sourceFilter}
        locale={locale}
        weather={weather}
        onPrevMonth={state.prevMonth}
        onNextMonth={state.nextMonth}
        onJumpToday={state.jumpToToday}
        onChangeSourceFilter={state.setSourceFilter}
        onNewTodo={handleOpenCreate}
        onClosePage={() => appStoreActions.closeCalendarPage()}
      />

      <div className="@container/calendar-body flex min-h-0 flex-1 flex-col overflow-y-auto scrollbar-sleek @[760px]/calendar-body:flex-row @[760px]/calendar-body:overflow-hidden">
        <div
          data-testid="calendar-left-pane"
          data-stage={state.detailStage}
          data-expanded={state.detailStage === 'expanded' ? 'true' : 'false'}
          className="flex min-w-0 shrink-0 flex-col overflow-hidden @[760px]/calendar-body:min-h-0 @[760px]/calendar-body:flex-1"
        >
          <CalendarFullMonthGrid
            monthTitle={monthTitle}
            locale={locale}
            cells={state.cells}
            gridItemsByDate={state.gridItemsByDate}
            weatherByDate={weather.dailyByDate}
            collapsed={state.detailStage === 'expanded'}
            fullHeight={state.detailStage === 'collapsed'}
            onSelectDate={state.selectDate}
          />

          <CalendarDetailDock
            selectedDate={state.selectedDate}
            intlLocale={intlLocale}
            locale={locale}
            detailStage={state.detailStage}
            detail={state.selectedDetail}
            weatherCity={weather.city}
            dayWeather={weather.dailyByDate.get(state.selectedDate)}
            onExpandDetail={state.expandDetail}
            onCollapseDetail={state.collapseDetail}
            onCreateTodo={handleOpenCreate}
            onToggleComplete={handleToggleComplete}
            onEditTodo={handleOpenEdit}
            onDeleteTodo={handleDeleteTodo}
            canOpenBotTarget={state.canOpenBotEntryTarget}
            onOpenBotTarget={state.openBotEntryTarget}
          />
        </div>

        <CalendarDaySidebar
          selectedDate={state.selectedDate}
          intlLocale={intlLocale}
          locale={locale}
          sourceFilter={state.sourceFilter}
          selectedItemId={state.selectedItemId}
          todos={state.selectedDayTodos}
          botEntries={state.selectedDayBots}
          botLoadError={state.botLoadError}
          onRetryBots={state.refreshBots}
          onSelectItem={state.selectItem}
          onToggleComplete={handleToggleComplete}
          onQuickAdd={handleQuickAdd}
        />
      </div>

      <CalendarTodoDialog
        open={dialogOpen}
        mode={dialogMode}
        initialDate={state.selectedDate}
        editingTodo={editingTodo}
        todayKey={state.todayKey}
        onOpenChange={setDialogOpen}
        onSubmit={(draft) => {
          if (dialogMode === 'edit' && editingTodo) {
            return state.editTodo(editingTodo.id, draft)
          }
          return state.addTodo(draft)
        }}
      />
    </RailPage>
  )
}
