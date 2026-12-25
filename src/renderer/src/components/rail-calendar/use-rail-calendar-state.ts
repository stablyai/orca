import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  aggregateCalendarDaySummaries,
  buildAdaptiveCalendarMonthCells,
  buildCalendarGridItemsByDate,
  shiftCalendarMonth,
  type CalendarDayGridItem,
  type CalendarMonthCell
} from './calendar-grid'
import { sortCalendarBotEntries, type CalendarBotEntry } from './calendar-bot-sources'
import {
  createCalendarTodo,
  deleteCalendarTodo,
  formatDateKey,
  parseDateKey,
  sortPersonalTodos,
  toggleCalendarTodoCompleted,
  updateCalendarTodo,
  type CalendarSourceFilter,
  type CalendarTodoDraft,
  type CalendarTodoItem
} from './calendar-todo-model'
import {
  loadCalendarTodos,
  saveCalendarTodos,
  subscribeCalendarStorage
} from './calendar-todo-storage'
import {
  collapseDetailStage,
  createInitialTwoStageState,
  expandDetailStage,
  resolveActiveSelectedItemId,
  selectDateInTwoStage,
  selectItemInTwoStage,
  type CalendarDetailStage,
  type CalendarTwoStageSelection
} from './calendar-two-stage-state'
import { useCalendarBotEntries } from './use-calendar-bot-entries'

export type { CalendarDayGridItem } from './calendar-grid'

export type SelectedCalendarDetail =
  | { kind: 'todo'; todo: CalendarTodoItem }
  | { kind: 'bot'; entry: CalendarBotEntry }
  | null

export type RailCalendarState = {
  todayKey: string
  selectedDate: string
  selectedItemId: string | null
  detailStage: CalendarDetailStage
  year: number
  monthIndex: number
  sourceFilter: CalendarSourceFilter
  cells: CalendarMonthCell[]
  gridItemsByDate: Map<string, CalendarDayGridItem[]>
  selectedDayTodos: CalendarTodoItem[]
  selectedDayBots: CalendarBotEntry[]
  selectedDetail: SelectedCalendarDetail
  selectDate: (dateKey: string) => void
  selectItem: (itemId: string) => void
  expandDetail: () => void
  collapseDetail: () => void
  prevMonth: () => void
  nextMonth: () => void
  jumpToToday: () => void
  setSourceFilter: (filter: CalendarSourceFilter) => void
  addTodo: (draft: CalendarTodoDraft) => void
  editTodo: (id: string, draft: CalendarTodoDraft) => void
  toggleComplete: (id: string) => void
  removeTodo: (id: string) => void
  openBotEntryTarget: (entry: CalendarBotEntry) => void
}

export function useRailCalendarState(fallbackBotLabel: string): RailCalendarState {
  const [todayKey, setTodayKey] = useState(() => formatDateKey(new Date()))
  const [cursor, setCursor] = useState(() => {
    const initial = new Date()
    return { year: initial.getFullYear(), monthIndex: initial.getMonth() }
  })
  const [sourceFilter, setSourceFilter] = useState<CalendarSourceFilter>('all')
  const [storedTodos, setStoredTodos] = useState<CalendarTodoItem[]>(() => loadCalendarTodos())
  const [stageState, setStageState] = useState<CalendarTwoStageSelection>(() =>
    createInitialTwoStageState(todayKey, null)
  )

  const botSources = useCalendarBotEntries(fallbackBotLabel)

  useEffect(() => {
    return subscribeCalendarStorage(() => {
      setStoredTodos(loadCalendarTodos())
    })
  }, [])

  const summaryByDate = useMemo(
    () => aggregateCalendarDaySummaries(storedTodos, botSources.entries),
    [storedTodos, botSources.entries]
  )

  const cells = useMemo(
    () =>
      buildAdaptiveCalendarMonthCells(
        cursor.year,
        cursor.monthIndex,
        stageState.selectedDate,
        todayKey,
        summaryByDate
      ),
    [cursor.year, cursor.monthIndex, stageState.selectedDate, todayKey, summaryByDate]
  )

  const gridItemsByDate = useMemo(
    () => buildCalendarGridItemsByDate(storedTodos, botSources.entries, sourceFilter),
    [storedTodos, botSources.entries, sourceFilter]
  )

  const selectedDayTodos = useMemo(
    () =>
      sourceFilter === 'bot'
        ? []
        : sortPersonalTodos(storedTodos.filter((todo) => todo.date === stageState.selectedDate)),
    [storedTodos, sourceFilter, stageState.selectedDate]
  )

  const selectedDayBots = useMemo(
    () =>
      sourceFilter === 'personal'
        ? []
        : sortCalendarBotEntries(
            botSources.entries.filter((entry) => entry.dateKey === stageState.selectedDate)
          ),
    [botSources.entries, sourceFilter, stageState.selectedDate]
  )

  const availableItemIds = useMemo(
    () => [...selectedDayTodos.map((t) => t.id), ...selectedDayBots.map((b) => b.id)],
    [selectedDayTodos, selectedDayBots]
  )

  const resolvedSelectedItemId = resolveActiveSelectedItemId(
    stageState.selectedItemId,
    availableItemIds
  )

  const selectedDetail: SelectedCalendarDetail = useMemo(() => {
    if (!resolvedSelectedItemId) {
      return null
    }
    const todo = selectedDayTodos.find((t) => t.id === resolvedSelectedItemId)
    if (todo) {
      return { kind: 'todo', todo }
    }
    const entry = selectedDayBots.find((b) => b.id === resolvedSelectedItemId)
    if (entry) {
      return { kind: 'bot', entry }
    }
    return null
  }, [resolvedSelectedItemId, selectedDayTodos, selectedDayBots])

  const mutateTodos = useCallback(
    (transform: (list: CalendarTodoItem[]) => CalendarTodoItem[]) => {
      const next = transform(storedTodos)
      setStoredTodos(next)
      saveCalendarTodos(next)
    },
    [storedTodos]
  )

  const selectDate = useCallback(
    (dateKey: string) => {
      const nextItems = gridItemsByDate.get(dateKey)
      setStageState((prev) => selectDateInTwoStage(prev, dateKey, nextItems?.[0]?.id ?? null))
      const parsed = parseDateKey(dateKey)
      if (parsed) {
        setCursor({ year: parsed.getFullYear(), monthIndex: parsed.getMonth() })
      }
    },
    [gridItemsByDate]
  )

  const selectItem = useCallback(
    (itemId: string) => setStageState((prev) => selectItemInTwoStage(prev, itemId)),
    []
  )
  const expandDetail = useCallback(() => setStageState((prev) => expandDetailStage(prev)), [])
  const collapseDetail = useCallback(() => setStageState((prev) => collapseDetailStage(prev)), [])
  const prevMonth = useCallback(
    () => setCursor((prev) => shiftCalendarMonth(prev.year, prev.monthIndex, -1)),
    []
  )
  const nextMonth = useCallback(
    () => setCursor((prev) => shiftCalendarMonth(prev.year, prev.monthIndex, 1)),
    []
  )

  const jumpToToday = useCallback(() => {
    const today = new Date()
    const key = formatDateKey(today)
    setTodayKey(key)
    setCursor({ year: today.getFullYear(), monthIndex: today.getMonth() })
    const nextItems = gridItemsByDate.get(key)
    setStageState((prev) => selectDateInTwoStage(prev, key, nextItems?.[0]?.id ?? null))
  }, [gridItemsByDate])

  const addTodo = useCallback(
    (draft: CalendarTodoDraft) => {
      const created = createCalendarTodo(draft)
      const next = [created, ...storedTodos]
      setStoredTodos(next)
      saveCalendarTodos(next)
      setStageState((prev) => ({
        ...prev,
        selectedDate: created.date,
        selectedItemId: created.id
      }))
      const parsed = parseDateKey(created.date)
      if (parsed) {
        setCursor({ year: parsed.getFullYear(), monthIndex: parsed.getMonth() })
      }
    },
    [storedTodos]
  )

  const editTodo = useCallback(
    (id: string, draft: CalendarTodoDraft) =>
      mutateTodos((list) => updateCalendarTodo(list, id, draft)),
    [mutateTodos]
  )
  const toggleComplete = useCallback(
    (id: string) => mutateTodos((list) => toggleCalendarTodoCompleted(list, id)),
    [mutateTodos]
  )
  const removeTodo = useCallback(
    (id: string) => mutateTodos((list) => deleteCalendarTodo(list, id)),
    [mutateTodos]
  )

  return {
    todayKey,
    selectedDate: stageState.selectedDate,
    selectedItemId: resolvedSelectedItemId,
    detailStage: stageState.detailStage,
    year: cursor.year,
    monthIndex: cursor.monthIndex,
    sourceFilter,
    cells,
    gridItemsByDate,
    selectedDayTodos,
    selectedDayBots,
    selectedDetail,
    selectDate,
    selectItem,
    expandDetail,
    collapseDetail,
    prevMonth,
    nextMonth,
    jumpToToday,
    setSourceFilter,
    addTodo,
    editTodo,
    toggleComplete,
    removeTodo,
    openBotEntryTarget: botSources.openEntryTarget
  }
}
