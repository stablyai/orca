import React, { useState } from 'react'
import { getIntlLocale } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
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

function resolveCalendarLocale(uiLanguage: string | undefined): {
  intlLocale: string
  locale: 'zh' | 'en'
} {
  const activeLang = uiLanguage && uiLanguage !== 'auto' ? uiLanguage : getIntlLocale()
  const normalized = activeLang.toLowerCase()
  if (normalized.startsWith('zh')) {
    return {
      intlLocale: normalized.includes('hant') || normalized.includes('tw') ? 'zh-TW' : 'zh-CN',
      locale: 'zh'
    }
  }
  return { intlLocale: activeLang || 'en-US', locale: 'en' }
}

export default function RailCalendarPage(): React.JSX.Element {
  const t = useTranslate()
  const uiLanguage = useAppStoreKey('settings', (settings) => settings?.uiLanguage)
  const { intlLocale, locale } = resolveCalendarLocale(uiLanguage)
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

  const handleQuickAdd = (title: string): void => {
    state.addTodo({
      title,
      date: state.selectedDate,
      reminderTime: null,
      assigner: defaultSelf,
      handler: defaultSelf,
      priority: 'medium',
      notes: ''
    })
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

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div
          data-testid="calendar-left-pane"
          data-stage={state.detailStage}
          data-expanded={state.detailStage === 'expanded' ? 'true' : 'false'}
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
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
            onToggleComplete={state.toggleComplete}
            onEditTodo={handleOpenEdit}
            onDeleteTodo={state.removeTodo}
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
          onSelectItem={state.selectItem}
          onToggleComplete={state.toggleComplete}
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
            state.editTodo(editingTodo.id, draft)
          } else {
            state.addTodo(draft)
          }
        }}
      />
    </RailPage>
  )
}
