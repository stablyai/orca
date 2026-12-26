import {
  formatDateKey,
  sortPersonalTodos,
  type CalendarSourceFilter,
  type CalendarTodoItem
} from './calendar-todo-model'
import { sortCalendarBotEntries, type CalendarBotEntry } from './calendar-bot-sources'

export type CalendarDayGridItem =
  | {
      kind: 'todo'
      id: string
      title: string
      time: string | null
      priority: CalendarTodoItem['priority']
      completed: boolean
    }
  | { kind: 'bot'; id: string; title: string; time: string | null }

export type CalendarDaySummary = {
  personalOpenCount: number
  personalCompletedCount: number
  botScheduleCount: number
  botItemCount: number
}

export type CalendarMonthCell = CalendarDaySummary & {
  dateKey: string
  dayOfMonth: number
  month: number
  inCurrentMonth: boolean
  isToday: boolean
  isSelected: boolean
  totalBotCount: number
}

const EMPTY_SUMMARY: CalendarDaySummary = {
  personalOpenCount: 0,
  personalCompletedCount: 0,
  botScheduleCount: 0,
  botItemCount: 0
}

export function shiftCalendarMonth(
  year: number,
  monthIndex: number,
  deltaMonths: number
): { year: number; monthIndex: number } {
  const shifted = new Date(year, monthIndex + deltaMonths, 1)
  return {
    year: shifted.getFullYear(),
    monthIndex: shifted.getMonth()
  }
}

export function aggregateCalendarDaySummaries(
  todos: readonly Pick<CalendarTodoItem, 'date' | 'completed'>[],
  botEntries: readonly { dateKey: string; kind: 'automation' | 'bot-item' }[]
): Map<string, CalendarDaySummary> {
  const byDate = new Map<string, CalendarDaySummary>()
  const ensure = (dateKey: string): CalendarDaySummary => {
    let summary = byDate.get(dateKey)
    if (!summary) {
      summary = {
        personalOpenCount: 0,
        personalCompletedCount: 0,
        botScheduleCount: 0,
        botItemCount: 0
      }
      byDate.set(dateKey, summary)
    }
    return summary
  }

  for (const todo of todos) {
    const summary = ensure(todo.date)
    if (todo.completed) {
      summary.personalCompletedCount += 1
    } else {
      summary.personalOpenCount += 1
    }
  }

  for (const entry of botEntries) {
    const summary = ensure(entry.dateKey)
    if (entry.kind === 'automation') {
      summary.botScheduleCount += 1
    } else {
      summary.botItemCount += 1
    }
  }

  return byDate
}

function createMonthCellsRange(
  year: number,
  monthIndex: number,
  selectedDateKey: string,
  todayKey: string,
  summaryByDate: ReadonlyMap<string, CalendarDaySummary>,
  totalDays: number
): CalendarMonthCell[] {
  const firstOfMonth = new Date(year, monthIndex, 1)
  // Convert Sunday (0) .. Saturday (6) into Monday (0) .. Sunday (6).
  const leadingDays = (firstOfMonth.getDay() + 6) % 7
  const gridStart = new Date(year, monthIndex, 1 - leadingDays)

  const cells: CalendarMonthCell[] = []
  for (let offset = 0; offset < totalDays; offset += 1) {
    const date = new Date(
      gridStart.getFullYear(),
      gridStart.getMonth(),
      gridStart.getDate() + offset
    )
    const dateKey = formatDateKey(date)
    const summary = summaryByDate.get(dateKey) ?? EMPTY_SUMMARY
    cells.push({
      dateKey,
      dayOfMonth: date.getDate(),
      month: date.getMonth() + 1,
      inCurrentMonth: date.getMonth() === monthIndex && date.getFullYear() === year,
      isToday: dateKey === todayKey,
      isSelected: dateKey === selectedDateKey,
      personalOpenCount: summary.personalOpenCount,
      personalCompletedCount: summary.personalCompletedCount,
      botScheduleCount: summary.botScheduleCount,
      botItemCount: summary.botItemCount,
      totalBotCount: summary.botScheduleCount + summary.botItemCount
    })
  }
  return cells
}

/** Builds a stable 6-week (42-day) Monday-first grid. */
export function buildCalendarMonthCells(
  year: number,
  monthIndex: number,
  selectedDateKey: string,
  todayKey: string,
  summaryByDate: ReadonlyMap<string, CalendarDaySummary>
): CalendarMonthCell[] {
  return createMonthCellsRange(year, monthIndex, selectedDateKey, todayKey, summaryByDate, 42)
}

/** Builds a compact Monday-first month grid with only the exact 4-6 weeks needed for the month. */
export function buildAdaptiveCalendarMonthCells(
  year: number,
  monthIndex: number,
  selectedDateKey: string,
  todayKey: string,
  summaryByDate: ReadonlyMap<string, CalendarDaySummary>
): CalendarMonthCell[] {
  const firstOfMonth = new Date(year, monthIndex, 1)
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate()
  const leadingDays = (firstOfMonth.getDay() + 6) % 7
  const totalWeeks = Math.ceil((leadingDays + daysInMonth) / 7)
  return createMonthCellsRange(
    year,
    monthIndex,
    selectedDateKey,
    todayKey,
    summaryByDate,
    totalWeeks * 7
  )
}

export function buildCalendarGridItemsByDate(
  todos: readonly CalendarTodoItem[],
  botEntries: readonly CalendarBotEntry[],
  sourceFilter: CalendarSourceFilter
): Map<string, CalendarDayGridItem[]> {
  const map = new Map<string, CalendarDayGridItem[]>()
  const push = (dateKey: string, item: CalendarDayGridItem): void => {
    const list = map.get(dateKey)
    if (list) {
      list.push(item)
    } else {
      map.set(dateKey, [item])
    }
  }
  if (sourceFilter !== 'bot') {
    for (const todo of sortPersonalTodos(todos)) {
      push(todo.date, {
        kind: 'todo',
        id: todo.id,
        title: todo.title,
        time: todo.reminderTime,
        priority: todo.priority,
        completed: todo.completed
      })
    }
  }
  if (sourceFilter !== 'personal') {
    for (const entry of sortCalendarBotEntries(botEntries)) {
      push(entry.dateKey, {
        kind: 'bot',
        id: entry.id,
        title: entry.title,
        time: entry.timeLabel
      })
    }
  }
  return map
}
