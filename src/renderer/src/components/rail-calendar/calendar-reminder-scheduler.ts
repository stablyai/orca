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

export async function deliverCalendarReminderNotification(input: {
  id: string
  title: string
  body: string
  attentionKey: string
}): Promise<CalendarReminderDeliveryOutcome> {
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
      toast.info(input.title, { description: input.body })
      return { channel: 'toast', delivered: true, reason: result.reason }
    } catch {
      toast.info(input.title, { description: input.body })
      return { channel: 'toast', delivered: true, reason: 'dispatch-error' }
    }
  }
  toast.info(input.title, { description: input.body })
  return { channel: 'toast', delivered: true, reason: 'no-desktop-bridge' }
}

/** Starts a local-only reminder watcher using a single next-due timeout; returns a dispose callback. */
export function startCalendarReminderWatcher(): () => void {
  let timerId: ReturnType<typeof setTimeout> | null = null
  let disposed = false

  const clearScheduledTimer = (): void => {
    if (timerId !== null) {
      clearTimeout(timerId)
      timerId = null
    }
  }

  const runCheckAndReschedule = (): void => {
    if (disposed) {
      return
    }
    clearScheduledTimer()
    const now = Date.now()
    const todos = loadCalendarTodos()
    const firedList = loadFiredReminderKeys()
    const firedSet = new Set(firedList)
    const dueList = findDueCalendarReminders(todos, firedSet, now)

    if (dueList.length > 0) {
      const nextFired = [...firedList]
      for (const due of dueList) {
        firedSet.add(due.reminderKey)
        nextFired.push(due.reminderKey)
        const bodyParts = [
          due.todo.reminderTime
            ? translate('railCalendar.reminder.dueAt', 'Scheduled for {{time}}', {
                time: due.todo.reminderTime
              })
            : null,
          due.todo.notes.trim() || null
        ].filter((part): part is string => Boolean(part))
        void deliverCalendarReminderNotification({
          id: `calendar-todo:${due.reminderKey}`,
          attentionKey: `calendar-reminder:${due.reminderKey}`,
          title: translate('railCalendar.reminder.notificationTitle', 'To-Do Reminder: {{title}}', {
            title: due.todo.title
          }),
          body:
            bodyParts.join(' · ') ||
            translate('railCalendar.reminder.defaultBody', 'A scheduled personal to-do is due now.')
        })
      }
      saveFiredReminderKeys(nextFired)
    }

    const nextDelay = computeNextReminderDelayMs(todos, firedSet, Date.now())
    if (nextDelay !== null && !disposed) {
      timerId = setTimeout(runCheckAndReschedule, nextDelay)
    }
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
