import { describe, expect, it } from 'vitest'
import { createCalendarTodo } from './calendar-todo-model'
import {
  CALENDAR_FIRED_REMINDERS_STORAGE_KEY,
  CALENDAR_TODOS_STORAGE_KEY,
  loadFiredReminderKeys,
  saveCalendarTodos
} from './calendar-todo-storage'
import {
  buildReminderKey,
  computeNextReminderDelayMs,
  findDueCalendarReminders,
  startCalendarReminderWatcher,
  type CalendarReminderDeliveryOutcome
} from './calendar-reminder-scheduler'

describe('calendar reminder scheduler and deduplication', () => {
  it('triggers due open reminders once and re-arms if rescheduled', () => {
    const dueTodo = createCalendarTodo(
      {
        title: 'Submit sprint summary',
        date: '2026-12-25',
        reminderTime: '10:30',
        priority: 'high',
        notes: ''
      },
      1_000,
      'todo-due'
    )
    const completedTodo = {
      ...createCalendarTodo(
        {
          title: 'Completed item',
          date: '2026-12-25',
          reminderTime: '10:00',
          priority: 'low',
          notes: ''
        },
        1_000,
        'todo-done'
      ),
      completed: true,
      completedAt: 2_000
    }
    const futureTodo = createCalendarTodo(
      {
        title: 'Afternoon review',
        date: '2026-12-25',
        reminderTime: '10:40',
        priority: 'medium',
        notes: ''
      },
      1_000,
      'todo-future'
    )

    const nowAt1031 = new Date(2026, 11, 25, 10, 31, 0, 0).getTime()
    const fired = new Set<string>()

    const firstPass = findDueCalendarReminders(
      [dueTodo, completedTodo, futureTodo],
      fired,
      nowAt1031
    )
    expect(firstPass.map((entry) => entry.todo.id)).toEqual(['todo-due'])

    const key = buildReminderKey(dueTodo)
    expect(key).toBe('todo-due@2026-12-25T10:30')
    fired.add(key!)

    // Deduplication prevents firing the same slot twice.
    expect(
      findDueCalendarReminders([dueTodo, completedTodo, futureTodo], fired, nowAt1031)
    ).toEqual([])

    // Next wake delay points accurately toward the 10:40 reminder (~9 minutes away).
    const delayMs = computeNextReminderDelayMs([dueTodo, futureTodo], fired, nowAt1031)
    expect(delayMs).toBeGreaterThan(8 * 60_000)
    expect(delayMs).toBeLessThanOrEqual(9 * 60_000 + 500)

    // Updating reminder time produces a new key so the updated slot can fire again.
    const rescheduled = { ...dueTodo, reminderTime: '10:31' }
    expect(findDueCalendarReminders([rescheduled], fired, nowAt1031).map((e) => e.todo.id)).toEqual(
      ['todo-due']
    )
  })

  it('ignores reminders older than the 24-hour grace window', () => {
    const oldTodo = createCalendarTodo(
      {
        title: 'Old reminder',
        date: '2026-12-20',
        reminderTime: '09:00',
        priority: 'low',
        notes: ''
      },
      1_000,
      'todo-old'
    )
    const now = new Date(2026, 11, 25, 10, 0, 0, 0).getTime()
    expect(findDueCalendarReminders([oldTodo], new Set(), now)).toEqual([])
    expect(computeNextReminderDelayMs([oldTodo], new Set(), now)).toBeNull()
  })

  it('persists fired keys only after delivery completes and retains them in memory on quota errors', async () => {
    const map = new Map<string, string>()
    let failFiredWrites = false
    const storage: Storage = {
      get length() {
        return map.size
      },
      clear: () => map.clear(),
      getItem: (key) => map.get(key) ?? null,
      key: (index) => Array.from(map.keys())[index] ?? null,
      removeItem: (key) => {
        map.delete(key)
      },
      setItem: (key, value) => {
        if (failFiredWrites && key === CALENDAR_FIRED_REMINDERS_STORAGE_KEY) {
          throw new Error('QuotaExceededError')
        }
        map.set(key, value)
      }
    }

    const dueTodo = createCalendarTodo(
      { title: 'Standup', date: '2026-12-25', reminderTime: '10:30', priority: 'high', notes: '' },
      1_000,
      'todo-defer'
    )
    storage.setItem(CALENDAR_TODOS_STORAGE_KEY, JSON.stringify([dueTodo]))
    const nowAt1031 = new Date(2026, 11, 25, 10, 31, 0, 0).getTime()

    let resolveDelivery!: (outcome: CalendarReminderDeliveryOutcome) => void
    let deliveryCalls = 0
    const dispose = startCalendarReminderWatcher({
      storage,
      now: () => nowAt1031,
      deliver: () => {
        deliveryCalls += 1
        return new Promise((resolve) => {
          resolveDelivery = resolve
        })
      }
    })

    // While delivery is in flight, reminder is not retired in storage yet and concurrent triggers do not duplicate it.
    expect(deliveryCalls).toBe(1)
    expect(loadFiredReminderKeys(storage)).toEqual([])
    saveCalendarTodos([dueTodo], storage)
    expect(deliveryCalls).toBe(1)

    // Even when persisting fired keys fails (quota), in-memory session set prevents re-delivery.
    failFiredWrites = true
    resolveDelivery({ channel: 'desktop', delivered: true })
    await Promise.resolve()
    await Promise.resolve()
    expect(loadFiredReminderKeys(storage)).toEqual([])

    saveCalendarTodos([dueTodo], storage)
    expect(deliveryCalls).toBe(1)

    // A second due item persists once writes succeed.
    failFiredWrites = false
    const secondTodo = createCalendarTodo(
      { title: 'Demo', date: '2026-12-25', reminderTime: '10:30', priority: 'medium', notes: '' },
      1_000,
      'todo-second'
    )
    saveCalendarTodos([dueTodo, secondTodo], storage)
    expect(deliveryCalls).toBe(2)
    resolveDelivery({ channel: 'desktop', delivered: true })
    await Promise.resolve()
    await Promise.resolve()
    expect(loadFiredReminderKeys(storage)).toContain('todo-second@2026-12-25T10:30')

    dispose()
  })
})
