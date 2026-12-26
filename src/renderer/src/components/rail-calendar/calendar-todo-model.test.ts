import { describe, expect, it } from 'vitest'
import {
  addDaysToDateKey,
  computeNextMinuteReminderTarget,
  createCalendarTodo,
  deleteCalendarTodo,
  filterPersonalTodos,
  rescheduleCalendarTodo,
  toggleCalendarTodoCompleted,
  updateCalendarTodo
} from './calendar-todo-model'
import {
  CALENDAR_TODOS_STORAGE_KEY,
  loadCalendarTodos,
  saveCalendarTodos,
  subscribeCalendarStorage
} from './calendar-todo-storage'

function createMemoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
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
      map.set(key, value)
    }
  }
}

describe('calendar todo CRUD and persistence', () => {
  it('supports create, update, toggle completion, reschedule, delete, and storage round-trip', () => {
    const storage = createMemoryStorage()
    const created = createCalendarTodo(
      {
        title: '  Prepare release review  ',
        date: '2026-12-25',
        reminderTime: '14:30',
        assigner: 'Owner',
        handler: 'Ops Lead',
        priority: 'high',
        notes: 'Check build logs'
      },
      1_000,
      'todo-1'
    )
    expect(created.title).toBe('Prepare release review')
    expect(created.reminderTime).toBe('14:30')
    expect(created.assigner).toBe('Owner')
    expect(created.handler).toBe('Ops Lead')
    expect(created.completed).toBe(false)

    let list = [created]
    list = updateCalendarTodo(
      list,
      'todo-1',
      {
        title: 'Finalize release review',
        priority: 'medium',
        reminderTime: '16:00',
        handler: 'Release Engineer'
      },
      2_000
    )
    expect(list[0]).toMatchObject({
      title: 'Finalize release review',
      priority: 'medium',
      reminderTime: '16:00',
      assigner: 'Owner',
      handler: 'Release Engineer',
      updatedAt: 2_000
    })

    list = rescheduleCalendarTodo(list, 'todo-1', '2026-12-27', 3_000)
    expect(list[0]?.date).toBe('2026-12-27')

    list = toggleCalendarTodoCompleted(list, 'todo-1', 4_000)
    expect(list[0]?.completed).toBe(true)
    expect(list[0]?.completedAt).toBe(4_000)

    saveCalendarTodos(list, storage)
    const reloaded = loadCalendarTodos(storage)
    expect(reloaded).toHaveLength(1)
    expect(reloaded[0]?.id).toBe('todo-1')
    expect(reloaded[0]?.completed).toBe(true)

    const afterDelete = deleteCalendarTodo(reloaded, 'todo-1')
    expect(afterDelete).toHaveLength(0)
  })

  it('recovers gracefully from malformed storage data', () => {
    const storage = createMemoryStorage()
    storage.setItem(CALENDAR_TODOS_STORAGE_KEY, '{bad json')
    expect(loadCalendarTodos(storage)).toEqual([])

    storage.setItem(
      CALENDAR_TODOS_STORAGE_KEY,
      JSON.stringify([
        { id: '', title: 'bad', date: '2026-12-25' },
        { id: 'ok-1', title: 'Valid item', date: '2026-12-25', reminderTime: '99:99' }
      ])
    )
    const loaded = loadCalendarTodos(storage)
    expect(loaded).toHaveLength(1)
    expect(loaded[0]).toMatchObject({
      id: 'ok-1',
      title: 'Valid item',
      reminderTime: null,
      assigner: '',
      handler: '',
      priority: 'medium'
    })
  })

  it('returns false and does not notify subscribers when storage.setItem throws', () => {
    const failingStorage: Storage = {
      ...createMemoryStorage(),
      setItem: () => {
        throw new Error('QuotaExceededError')
      }
    }
    let notified = 0
    const unsubscribe = subscribeCalendarStorage(() => {
      notified += 1
    })
    try {
      const todo = createCalendarTodo(
        {
          title: 'Quota test',
          date: '2026-12-25',
          reminderTime: null,
          priority: 'medium',
          notes: ''
        },
        1_000,
        'todo-quota'
      )
      expect(saveCalendarTodos([todo], failingStorage)).toBe(false)
      expect(notified).toBe(0)

      const okStorage = createMemoryStorage()
      expect(saveCalendarTodos([todo], okStorage)).toBe(true)
      expect(notified).toBe(1)
    } finally {
      unsubscribe()
    }
  })

  it('rounds +1 min reminder targets up to a minute boundary so reminders stay >= 60s ahead', () => {
    const at103045 = new Date(2026, 11, 25, 10, 30, 45, 0).getTime()
    expect(computeNextMinuteReminderTarget(at103045)).toEqual({
      date: '2026-12-25',
      reminderTime: '10:32'
    })
    const at103000 = new Date(2026, 11, 25, 10, 30, 0, 0).getTime()
    expect(computeNextMinuteReminderTarget(at103000)).toEqual({
      date: '2026-12-25',
      reminderTime: '10:31'
    })
    const at235930 = new Date(2026, 11, 25, 23, 59, 30, 0).getTime()
    expect(computeNextMinuteReminderTarget(at235930)).toEqual({
      date: '2026-12-26',
      reminderTime: '00:01'
    })
  })
})

describe('calendar todo view filters', () => {
  const today = '2026-12-25'
  const todos = [
    createCalendarTodo(
      { title: 'Today early', date: today, reminderTime: '09:00', priority: 'low', notes: '' },
      10,
      't-today-early'
    ),
    createCalendarTodo(
      { title: 'Today high', date: today, reminderTime: null, priority: 'high', notes: '' },
      20,
      't-today-high'
    ),
    createCalendarTodo(
      {
        title: 'Day +3',
        date: addDaysToDateKey(today, 3),
        reminderTime: '11:00',
        priority: 'medium',
        notes: ''
      },
      30,
      't-day-3'
    ),
    createCalendarTodo(
      {
        title: 'Day +10',
        date: addDaysToDateKey(today, 10),
        reminderTime: null,
        priority: 'low',
        notes: ''
      },
      40,
      't-day-10'
    ),
    {
      ...createCalendarTodo(
        { title: 'Done today', date: today, reminderTime: null, priority: 'medium', notes: '' },
        50,
        't-done'
      ),
      completed: true,
      completedAt: 60
    }
  ]

  it('filters by selected date, today, next 7 days, all open, and completed', () => {
    expect(
      filterPersonalTodos(todos, 'selected-date', today, today).map((item) => item.id)
    ).toEqual(['t-today-early', 't-today-high', 't-done'])

    expect(filterPersonalTodos(todos, 'today', '2026-12-28', today).map((item) => item.id)).toEqual(
      ['t-today-early', 't-today-high', 't-done']
    )

    expect(filterPersonalTodos(todos, 'next-7-days', today, today).map((item) => item.id)).toEqual([
      't-today-early',
      't-today-high',
      't-day-3'
    ])

    expect(filterPersonalTodos(todos, 'all-open', today, today).map((item) => item.id)).toEqual([
      't-today-early',
      't-today-high',
      't-day-3',
      't-day-10'
    ])

    expect(filterPersonalTodos(todos, 'completed', today, today).map((item) => item.id)).toEqual([
      't-done'
    ])
  })
})
