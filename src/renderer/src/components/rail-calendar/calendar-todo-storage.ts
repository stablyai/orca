import { isPlainRecord } from '#shared/validation/plain-record'
import {
  isValidDateKey,
  normalizeReminderTime,
  type CalendarTodoItem,
  type CalendarTodoPriority
} from './calendar-todo-model'

export const CALENDAR_TODOS_STORAGE_KEY = 'orca.rail-calendar.todos.v1'
export const CALENDAR_FIRED_REMINDERS_STORAGE_KEY = 'orca.rail-calendar.fired-reminders.v1'

const MAX_FIRED_REMINDER_KEYS = 500
const listeners = new Set<() => void>()

function getDefaultStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    return null
  }
}

function isValidPriority(value: unknown): value is CalendarTodoPriority {
  return value === 'high' || value === 'medium' || value === 'low'
}

function sanitizeStoredTodo(raw: unknown): CalendarTodoItem | null {
  if (!isPlainRecord(raw)) {
    return null
  }
  const candidate = raw
  if (
    typeof candidate.id !== 'string' ||
    !candidate.id.trim() ||
    typeof candidate.title !== 'string' ||
    !candidate.title.trim() ||
    typeof candidate.date !== 'string' ||
    !isValidDateKey(candidate.date)
  ) {
    return null
  }
  const now = Date.now()
  const reminderTime =
    typeof candidate.reminderTime === 'string'
      ? normalizeReminderTime(candidate.reminderTime)
      : null
  const completed = candidate.completed === true
  return {
    id: candidate.id,
    title: candidate.title.trim(),
    date: candidate.date,
    reminderTime,
    priority: isValidPriority(candidate.priority) ? candidate.priority : 'medium',
    assigner: typeof candidate.assigner === 'string' ? candidate.assigner.trim() : '',
    handler: typeof candidate.handler === 'string' ? candidate.handler.trim() : '',
    notes: typeof candidate.notes === 'string' ? candidate.notes : '',
    completed,
    completedAt:
      completed &&
      typeof candidate.completedAt === 'number' &&
      Number.isFinite(candidate.completedAt)
        ? candidate.completedAt
        : null,
    createdAt:
      typeof candidate.createdAt === 'number' && Number.isFinite(candidate.createdAt)
        ? candidate.createdAt
        : now,
    updatedAt:
      typeof candidate.updatedAt === 'number' && Number.isFinite(candidate.updatedAt)
        ? candidate.updatedAt
        : now
  }
}

export function loadCalendarTodos(
  storage: Storage | null = getDefaultStorage()
): CalendarTodoItem[] {
  if (!storage) {
    return []
  }
  try {
    const raw = storage.getItem(CALENDAR_TODOS_STORAGE_KEY)
    if (!raw) {
      return []
    }
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return []
    }
    return parsed.map(sanitizeStoredTodo).filter((item): item is CalendarTodoItem => item !== null)
  } catch {
    return []
  }
}

export function saveCalendarTodos(
  todos: readonly CalendarTodoItem[],
  storage: Storage | null = getDefaultStorage()
): void {
  if (!storage) {
    return
  }
  try {
    storage.setItem(CALENDAR_TODOS_STORAGE_KEY, JSON.stringify(todos))
  } catch {
    // Ignore quota/storage errors in restricted environments.
  }
  notifyCalendarStorageListeners()
}

export function loadFiredReminderKeys(storage: Storage | null = getDefaultStorage()): string[] {
  if (!storage) {
    return []
  }
  try {
    const raw = storage.getItem(CALENDAR_FIRED_REMINDERS_STORAGE_KEY)
    if (!raw) {
      return []
    }
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return []
    }
    return parsed.filter((item): item is string => typeof item === 'string' && item.length > 0)
  } catch {
    return []
  }
}

export function saveFiredReminderKeys(
  keys: readonly string[],
  storage: Storage | null = getDefaultStorage()
): void {
  if (!storage) {
    return
  }
  const deduped = Array.from(new Set(keys)).slice(-MAX_FIRED_REMINDER_KEYS)
  try {
    storage.setItem(CALENDAR_FIRED_REMINDERS_STORAGE_KEY, JSON.stringify(deduped))
  } catch {
    // Ignore storage write errors.
  }
}

export function subscribeCalendarStorage(listener: () => void): () => void {
  listeners.add(listener)
  const onStorage = (event: StorageEvent): void => {
    if (
      event.key === CALENDAR_TODOS_STORAGE_KEY ||
      event.key === CALENDAR_FIRED_REMINDERS_STORAGE_KEY
    ) {
      listener()
    }
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', onStorage)
  }
  return () => {
    listeners.delete(listener)
    if (typeof window !== 'undefined') {
      window.removeEventListener('storage', onStorage)
    }
  }
}

function notifyCalendarStorageListeners(): void {
  for (const listener of listeners) {
    listener()
  }
}
