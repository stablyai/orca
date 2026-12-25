import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'

export type CalendarTodoPriority = 'high' | 'medium' | 'low'

export type CalendarViewFilter =
  | 'selected-date'
  | 'today'
  | 'next-7-days'
  | 'all-open'
  | 'completed'

export type CalendarSourceFilter = 'all' | 'personal' | 'bot'

export type CalendarTodoItem = {
  id: string
  title: string
  /** Local date key in YYYY-MM-DD format. */
  date: string
  /** Optional local 24-hour reminder time in HH:mm format. */
  reminderTime: string | null
  priority: CalendarTodoPriority
  assigner: string
  handler: string
  notes: string
  completed: boolean
  completedAt: number | null
  createdAt: number
  updatedAt: number
}

export type CalendarTodoDraft = {
  title: string
  date: string
  reminderTime: string | null
  priority: CalendarTodoPriority
  assigner?: string
  handler?: string
  notes: string
}

const DATE_KEY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/
const TIME_HM_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/

const PRIORITY_RANK: Record<CalendarTodoPriority, number> = {
  high: 0,
  medium: 1,
  low: 2
}

function padTwo(value: number): string {
  return String(value).padStart(2, '0')
}

export function formatDateKey(date: Date): string {
  return `${date.getFullYear()}-${padTwo(date.getMonth() + 1)}-${padTwo(date.getDate())}`
}

export function formatTimeHm(date: Date): string {
  return `${padTwo(date.getHours())}:${padTwo(date.getMinutes())}`
}

/** Rounds `now + 60_000` up to a minute boundary so minute-precision reminders stay >= 1 min ahead. */
export function computeNextMinuteReminderTarget(now: number = Date.now()): {
  date: string
  reminderTime: string
} {
  const targetMs = Math.ceil((now + 60_000) / 60_000) * 60_000
  const target = new Date(targetMs)
  return {
    date: formatDateKey(target),
    reminderTime: formatTimeHm(target)
  }
}

export function parseDateKey(dateKey: string): Date | null {
  const match = DATE_KEY_PATTERN.exec(dateKey.trim())
  if (!match) {
    return null
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const parsed = new Date(year, month - 1, day, 0, 0, 0, 0)
  if (
    parsed.getFullYear() !== year ||
    parsed.getMonth() !== month - 1 ||
    parsed.getDate() !== day
  ) {
    return null
  }
  return parsed
}

export function isValidDateKey(value: string): boolean {
  return parseDateKey(value) !== null
}

export function isValidReminderTime(value: string | null | undefined): boolean {
  if (!value) {
    return false
  }
  return TIME_HM_PATTERN.test(value.trim())
}

export function normalizeReminderTime(value: string | null | undefined): string | null {
  if (!value) {
    return null
  }
  const trimmed = value.trim()
  return TIME_HM_PATTERN.test(trimmed) ? trimmed : null
}

export function addDaysToDateKey(dateKey: string, deltaDays: number): string {
  const base = parseDateKey(dateKey) ?? new Date()
  const shifted = new Date(base.getFullYear(), base.getMonth(), base.getDate() + deltaDays)
  return formatDateKey(shifted)
}

export function getReminderTimestamp(dateKey: string, reminderTime: string | null): number | null {
  const normalized = normalizeReminderTime(reminderTime)
  if (!normalized) {
    return null
  }
  const base = parseDateKey(dateKey)
  if (!base) {
    return null
  }
  const [hoursText, minutesText] = normalized.split(':')
  base.setHours(Number(hoursText), Number(minutesText), 0, 0)
  return base.getTime()
}

export function isDateKeyWithinRange(
  dateKey: string,
  startDateKey: string,
  endDateKey: string
): boolean {
  return dateKey >= startDateKey && dateKey <= endDateKey
}

function createTodoId(): string {
  return `todo_${createNonSecureContextUuid()}`
}

export function createCalendarTodo(
  draft: CalendarTodoDraft,
  now = Date.now(),
  explicitId?: string
): CalendarTodoItem {
  const title = draft.title.trim()
  if (!title) {
    throw new Error('Todo title cannot be empty')
  }
  const date = isValidDateKey(draft.date) ? draft.date : formatDateKey(new Date(now))
  return {
    id: explicitId ?? createTodoId(),
    title,
    date,
    reminderTime: normalizeReminderTime(draft.reminderTime),
    priority: draft.priority,
    assigner: (draft.assigner ?? '').trim(),
    handler: (draft.handler ?? '').trim(),
    notes: draft.notes.trim(),
    completed: false,
    completedAt: null,
    createdAt: now,
    updatedAt: now
  }
}

export function updateCalendarTodo(
  todos: readonly CalendarTodoItem[],
  id: string,
  patch: Partial<CalendarTodoDraft>,
  now = Date.now()
): CalendarTodoItem[] {
  return todos.map((item) => {
    if (item.id !== id) {
      return item
    }
    const nextTitle = patch.title !== undefined ? patch.title.trim() : item.title
    const nextDate = patch.date !== undefined && isValidDateKey(patch.date) ? patch.date : item.date
    const nextReminderTime =
      patch.reminderTime !== undefined
        ? normalizeReminderTime(patch.reminderTime)
        : item.reminderTime
    return {
      ...item,
      title: nextTitle || item.title,
      date: nextDate,
      reminderTime: nextReminderTime,
      priority: patch.priority ?? item.priority,
      assigner: patch.assigner !== undefined ? patch.assigner.trim() : item.assigner,
      handler: patch.handler !== undefined ? patch.handler.trim() : item.handler,
      notes: patch.notes !== undefined ? patch.notes.trim() : item.notes,
      updatedAt: now
    }
  })
}

export function toggleCalendarTodoCompleted(
  todos: readonly CalendarTodoItem[],
  id: string,
  now = Date.now()
): CalendarTodoItem[] {
  return todos.map((item) => {
    if (item.id !== id) {
      return item
    }
    const nextCompleted = !item.completed
    return {
      ...item,
      completed: nextCompleted,
      completedAt: nextCompleted ? now : null,
      updatedAt: now
    }
  })
}

export function rescheduleCalendarTodo(
  todos: readonly CalendarTodoItem[],
  id: string,
  nextDate: string,
  now = Date.now()
): CalendarTodoItem[] {
  if (!isValidDateKey(nextDate)) {
    return [...todos]
  }
  return todos.map((item) =>
    item.id === id
      ? {
          ...item,
          date: nextDate,
          updatedAt: now
        }
      : item
  )
}

export function deleteCalendarTodo(
  todos: readonly CalendarTodoItem[],
  id: string
): CalendarTodoItem[] {
  return todos.filter((item) => item.id !== id)
}

export function sortPersonalTodos(todos: readonly CalendarTodoItem[]): CalendarTodoItem[] {
  return [...todos].sort((left, right) => {
    if (left.completed !== right.completed) {
      return left.completed ? 1 : -1
    }
    if (left.date !== right.date) {
      return left.date.localeCompare(right.date)
    }
    if (left.reminderTime !== right.reminderTime) {
      if (left.reminderTime && !right.reminderTime) {
        return -1
      }
      if (!left.reminderTime && right.reminderTime) {
        return 1
      }
      if (left.reminderTime && right.reminderTime) {
        return left.reminderTime.localeCompare(right.reminderTime)
      }
    }
    if (left.priority !== right.priority) {
      return PRIORITY_RANK[left.priority] - PRIORITY_RANK[right.priority]
    }
    return right.updatedAt - left.updatedAt
  })
}

export function filterPersonalTodos(
  todos: readonly CalendarTodoItem[],
  viewFilter: CalendarViewFilter,
  selectedDate: string,
  todayKey: string
): CalendarTodoItem[] {
  const nextSevenEnd = addDaysToDateKey(todayKey, 6)
  const matched = todos.filter((todo) => {
    switch (viewFilter) {
      case 'selected-date':
        return todo.date === selectedDate
      case 'today':
        return todo.date === todayKey
      case 'next-7-days':
        return !todo.completed && isDateKeyWithinRange(todo.date, todayKey, nextSevenEnd)
      case 'all-open':
        return !todo.completed
      case 'completed':
        return todo.completed
    }
  })
  return sortPersonalTodos(matched)
}
