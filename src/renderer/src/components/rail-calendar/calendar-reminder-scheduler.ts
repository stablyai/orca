import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { getReminderTimestamp, type CalendarTodoItem } from './calendar-todo-model'
import {
  loadCalendarTodos,
  loadFiredReminderKeys,
  saveFiredReminderKeys,
  subscribeCalendarStorage
} from './calendar-todo-storage'

/** Ignore missed reminders older than 24 hours so old backlog items do not spam on startup. */
export const REMINDER_MAX_GRACE_MS = 24 * 60 * 60_000
/** Cap single timeout sleep to 30 minutes so system clock / sleep-wake stays responsive. */
export const MAX_REMINDER_SLEEP_MS = 30 * 60_000

export type DueCalendarReminder = {
  todo: CalendarTodoItem
  reminderKey: string
  scheduledAt: number
}

export type CalendarReminderDeliveryOutcome = {
  channel: 'desktop' | 'toast'
  delivered: boolean
  reason?: string
}

export function buildReminderKey(
  todo: Pick<CalendarTodoItem, 'id' | 'date' | 'reminderTime'>
): string | null {
  if (!todo.reminderTime) {
    return null
  }
  return `${todo.id}@${todo.date}T${todo.reminderTime}`
}

export function findDueCalendarReminders(
  todos: readonly CalendarTodoItem[],
  firedKeys: ReadonlySet<string>,
  now: number
): DueCalendarReminder[] {
  const due: DueCalendarReminder[] = []
  for (const todo of todos) {
    if (todo.completed || !todo.reminderTime) {
      continue
    }
    const scheduledAt = getReminderTimestamp(todo.date, todo.reminderTime)
    const reminderKey = buildReminderKey(todo)
    if (scheduledAt === null || reminderKey === null) {
      continue
    }
    if (firedKeys.has(reminderKey)) {
      continue
    }
    if (now >= scheduledAt && now - scheduledAt <= REMINDER_MAX_GRACE_MS) {
      due.push({ todo, reminderKey, scheduledAt })
    }
  }
  return due.sort((left, right) => left.scheduledAt - right.scheduledAt)
}

export function computeNextReminderDelayMs(
  todos: readonly CalendarTodoItem[],
  firedKeys: ReadonlySet<string>,
  now: number
): number | null {
  let nearestFuture: number | null = null
  for (const todo of todos) {
    if (todo.completed || !todo.reminderTime) {
      continue
    }
    const scheduledAt = getReminderTimestamp(todo.date, todo.reminderTime)
    const reminderKey = buildReminderKey(todo)
    if (scheduledAt === null || reminderKey === null || firedKeys.has(reminderKey)) {
      continue
    }
    if (now >= scheduledAt && now - scheduledAt <= REMINDER_MAX_GRACE_MS) {
      return 0
    }
    if (scheduledAt > now) {
      nearestFuture = nearestFuture === null ? scheduledAt : Math.min(nearestFuture, scheduledAt)
    }
  }
  if (nearestFuture === null) {
    return null
  }
  return Math.min(Math.max(1_000, nearestFuture - now + 200), MAX_REMINDER_SLEEP_MS)
}

export type CalendarReminderDeliveryInput = {
  id: string
  title: string
  body: string
  attentionKey: string
  isDisposed?: () => boolean
}

export async function deliverCalendarReminderNotification(
  input: CalendarReminderDeliveryInput
): Promise<CalendarReminderDeliveryOutcome> {
  const dispatch = typeof window !== 'undefined' ? window.api?.notifications?.dispatch : undefined
  if (typeof dispatch === 'function') {
    try {
      const result = await dispatch({
        source: 'calendar-reminder',
        notificationId: input.id,
        attentionKey: input.attentionKey,
        reminderTitle: input.title,
        reminderBody: input.body
      })
      if (result.delivered) {
        return { channel: 'desktop', delivered: true }
      }
      if (input.isDisposed?.()) {
        return { channel: 'toast', delivered: false, reason: 'disposed' }
      }
      toast.info(input.title, { description: input.body })
      return { channel: 'toast', delivered: true, reason: result.reason }
    } catch {
      if (input.isDisposed?.()) {
        return { channel: 'toast', delivered: false, reason: 'disposed' }
      }
      toast.info(input.title, { description: input.body })
      return { channel: 'toast', delivered: true, reason: 'dispatch-error' }
    }
  }
  if (input.isDisposed?.()) {
    return { channel: 'toast', delivered: false, reason: 'disposed' }
  }
  toast.info(input.title, { description: input.body })
  return { channel: 'toast', delivered: true, reason: 'no-desktop-bridge' }
}

export type CalendarReminderWatcherOptions = {
  deliver?: (input: CalendarReminderDeliveryInput) => Promise<CalendarReminderDeliveryOutcome>
  storage?: Storage | null
  now?: () => number
}

/** Starts a local-only reminder watcher using a single next-due timeout; returns a dispose callback. */
export function startCalendarReminderWatcher(
  options: CalendarReminderWatcherOptions = {}
): () => void {
  const deliver = options.deliver ?? deliverCalendarReminderNotification
  const nowFn = options.now ?? Date.now
  const hasExplicitStorage = Object.hasOwn(options, 'storage')
  const readTodos = (): CalendarTodoItem[] =>
    hasExplicitStorage ? loadCalendarTodos(options.storage) : loadCalendarTodos()
  const readFired = (): string[] =>
    hasExplicitStorage ? loadFiredReminderKeys(options.storage) : loadFiredReminderKeys()
  const writeFired = (keys: readonly string[]): boolean =>
    hasExplicitStorage ? saveFiredReminderKeys(keys, options.storage) : saveFiredReminderKeys(keys)

  let timerId: ReturnType<typeof setTimeout> | null = null
  let disposed = false
  // Retain delivered keys in memory so a storage quota error cannot re-fire during this session.
  const sessionFiredKeys = new Set<string>(readFired())
  const pendingKeys = new Set<string>()

  const clearScheduledTimer = (): void => {
    if (timerId !== null) {
      clearTimeout(timerId)
      timerId = null
    }
  }

  const collectExcludedKeys = (): Set<string> => {
    for (const key of readFired()) {
      sessionFiredKeys.add(key)
    }
    const excluded = new Set<string>(sessionFiredKeys)
    for (const key of pendingKeys) {
      excluded.add(key)
    }
    return excluded
  }

  const scheduleNext = (todos: readonly CalendarTodoItem[]): void => {
    if (disposed) {
      return
    }
    clearScheduledTimer()
    const nextDelay = computeNextReminderDelayMs(todos, collectExcludedKeys(), nowFn())
    if (nextDelay !== null && !disposed) {
      timerId = setTimeout(runCheckAndReschedule, nextDelay)
    }
  }

  const runCheckAndReschedule = (): void => {
    if (disposed) {
      return
    }
    clearScheduledTimer()
    const now = nowFn()
    const todos = readTodos()
    const excludedKeys = collectExcludedKeys()
    const dueList = findDueCalendarReminders(todos, excludedKeys, now)

    for (const due of dueList) {
      pendingKeys.add(due.reminderKey)
      excludedKeys.add(due.reminderKey)
      const bodyParts = [
        due.todo.reminderTime
          ? translate('railCalendar.reminder.dueAt', 'Scheduled for {{time}}', {
              time: due.todo.reminderTime
            })
          : null,
        due.todo.notes.trim() || null
      ].filter((part): part is string => Boolean(part))
      void deliver({
        id: `calendar-todo:${due.reminderKey}`,
        attentionKey: `calendar-reminder:${due.reminderKey}`,
        title: translate('railCalendar.reminder.notificationTitle', 'To-Do Reminder: {{title}}', {
          title: due.todo.title
        }),
        body:
          bodyParts.join(' · ') ||
          translate('railCalendar.reminder.defaultBody', 'A scheduled personal to-do is due now.'),
        isDisposed: () => disposed
      })
        .then((outcome) => {
          pendingKeys.delete(due.reminderKey)
          if (outcome.delivered) {
            sessionFiredKeys.add(due.reminderKey)
            writeFired([...readFired(), ...sessionFiredKeys])
          }
          if (!disposed) {
            scheduleNext(readTodos())
          }
        })
        .catch(() => {
          pendingKeys.delete(due.reminderKey)
          if (!disposed) {
            scheduleNext(readTodos())
          }
        })
    }

    scheduleNext(todos)
  }

  runCheckAndReschedule()
  const unsubscribe = subscribeCalendarStorage(runCheckAndReschedule)
  const onVisibility = (): void => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      runCheckAndReschedule()
    }
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibility)
  }

  return () => {
    disposed = true
    clearScheduledTimer()
    unsubscribe()
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }
}
