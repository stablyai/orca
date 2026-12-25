import { describe, expect, it } from 'vitest'
import { createCalendarTodo } from './calendar-todo-model'
import {
  buildReminderKey,
  computeNextReminderDelayMs,
  findDueCalendarReminders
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
})
