import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import SyncDatabase from '../sync-database'
import { SqliteIdleShrinkTimer } from './sqlite-idle-shrink-timer'

let db: SyncDatabase | null = null
let timer: SqliteIdleShrinkTimer | null = null

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
})

afterEach(() => {
  timer?.clear()
  timer = null
  db?.close()
  db = null
  vi.useRealTimers()
})

it('sqlite_idle_shrink_timer_reschedules_when_database_is_in_transaction', () => {
  db = new SyncDatabase(':memory:')
  const pragma = vi.spyOn(db, 'pragma')
  timer = new SqliteIdleShrinkTimer(30_000)

  db.exec('BEGIN')
  expect(db.isTransaction).toBe(true)

  const currentDb = db
  timer.schedule(() => currentDb)
  vi.advanceTimersByTime(30_000)

  expect(pragma).not.toHaveBeenCalledWith('shrink_memory')
  expect(vi.getTimerCount()).toBe(1)

  db.exec('COMMIT')
  expect(db.isTransaction).toBe(false)

  vi.advanceTimersByTime(29_999)
  expect(pragma).not.toHaveBeenCalledWith('shrink_memory')

  vi.advanceTimersByTime(1)
  expect(pragma.mock.calls.filter(([sql]) => sql === 'shrink_memory')).toHaveLength(1)

  vi.advanceTimersByTime(60_000)
  expect(pragma.mock.calls.filter(([sql]) => sql === 'shrink_memory')).toHaveLength(1)
  expect(vi.getTimerCount()).toBe(0)
})

it('backs off zero-delay shrink retries to 1000ms while database is in a transaction', () => {
  db = new SyncDatabase(':memory:')
  const pragma = vi.spyOn(db, 'pragma')
  const currentDb = db
  const getDb = vi.fn(() => currentDb)
  timer = new SqliteIdleShrinkTimer(0)

  db.exec('BEGIN')
  timer.schedule(getDb)
  vi.advanceTimersByTime(0)
  expect(getDb).toHaveBeenCalledTimes(1)
  expect(pragma).not.toHaveBeenCalledWith('shrink_memory')

  vi.advanceTimersByTime(999)
  expect(getDb).toHaveBeenCalledTimes(1)

  vi.advanceTimersByTime(1)
  expect(getDb).toHaveBeenCalledTimes(2)
  expect(pragma).not.toHaveBeenCalledWith('shrink_memory')

  db.exec('COMMIT')
  vi.advanceTimersByTime(999)
  expect(pragma).not.toHaveBeenCalledWith('shrink_memory')

  vi.advanceTimersByTime(1)
  expect(pragma.mock.calls.filter(([sql]) => sql === 'shrink_memory')).toHaveLength(1)
  expect(vi.getTimerCount()).toBe(0)
})

it('retries transaction-deferred shrink after the configured quiet window instead of every second', () => {
  db = new SyncDatabase(':memory:')
  const pragma = vi.spyOn(db, 'pragma')
  const currentDb = db
  const getDb = vi.fn(() => currentDb)
  timer = new SqliteIdleShrinkTimer(30_000)

  db.exec('BEGIN')
  timer.schedule(getDb)
  vi.advanceTimersByTime(30_000)
  expect(getDb).toHaveBeenCalledTimes(1)
  expect(pragma).not.toHaveBeenCalledWith('shrink_memory')

  vi.advanceTimersByTime(29_999)
  expect(getDb).toHaveBeenCalledTimes(1)

  vi.advanceTimersByTime(1)
  expect(getDb).toHaveBeenCalledTimes(2)
  expect(pragma).not.toHaveBeenCalledWith('shrink_memory')
})
