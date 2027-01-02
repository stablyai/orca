import { expect, it, vi } from 'vitest'
import type { CloudDatabase as PushDatabase } from '@orca-cloud/cloud-database/cloud-database'
import {
  limitPushDatabaseConcurrency,
  reserveRequestConnection,
  reserveSessionConnection
} from './push-background-database.js'
import { createPushServer } from '../push-server.js'
import { testPushConfig } from '../http/push-server-harness.test-fixture.js'

function concurrencyProbe(capacity: number) {
  let active = 0
  let peak = 0
  const reached = Promise.withResolvers<void>()
  const released = Promise.withResolvers<void>()
  const hold = async <T>(value: T): Promise<T> => {
    peak = Math.max(peak, ++active)
    if (active === capacity) {
      reached.resolve()
    }
    await released.promise
    active--
    return value
  }
  const database: PushDatabase = {
    dialect: 'postgres',
    query: () => hold([]),
    transaction: (operation) => hold(undefined).then(() => operation(database)),
    lockQuotaScope: async () => undefined,
    tryLockScope: async () => true,
    tryLockSharedScope: async () => true,
    afterCommit: () => undefined,
    close: async () => undefined
  }
  return { database, peak: () => peak, reached: reached.promise, release: released.resolve }
}

it.each([
  [2, 1],
  [10, 8],
  [1, 1]
])('lets background work hold at most poolMax - 2 of %i connections', async (poolMax, cap) => {
  const probe = concurrencyProbe(cap)
  const background = reserveRequestConnection(probe.database, poolMax)
  const pending = Promise.all(
    Array.from({ length: 12 }, (_, index) =>
      index % 2 ? background.query('SELECT 1') : background.transaction(async () => undefined)
    )
  )
  await probe.reached
  probe.release()
  await pending
  expect(probe.peak()).toBe(cap)
})

it('keeps a connection for a session check while sends and claims hold all the others', async () => {
  let active = 0
  const held: (() => void)[] = []
  const pool: PushDatabase = {
    dialect: 'postgres',
    query: async () => {
      if (active >= 10) {
        throw new Error('pool full')
      }
      return []
    },
    transaction: async () => {
      active++
      await new Promise<void>((resolve) => held.push(resolve))
      active--
      return undefined as never
    },
    lockQuotaScope: async () => undefined,
    tryLockScope: async () => true,
    tryLockSharedScope: async () => true,
    afterCommit: () => undefined,
    close: async () => undefined
  }
  const shared = reserveSessionConnection(pool, 10)
  const background = reserveRequestConnection(shared, 10)
  const work = [
    ...Array.from({ length: 20 }, () => background.transaction(async () => undefined)),
    ...Array.from({ length: 20 }, () => shared.transaction(async () => undefined))
  ]
  expect(active).toBe(9)
  await expect(pool.query('SELECT 1')).resolves.toEqual([])
  while (held.length > 0) {
    held.shift()?.()
    await new Promise((resolve) => setImmediate(resolve))
  }
  await Promise.all(work)
  expect(active).toBe(0)
})

it('fails a caller that waits too long, and gives its place to the next', async () => {
  vi.useFakeTimers()
  try {
    const probe = concurrencyProbe(1)
    const limited = limitPushDatabaseConcurrency(probe.database, 1, 2_000)
    const first = limited.query('SELECT 1')
    const late = expect(limited.query('SELECT 2')).rejects.toThrow('connection_timeout')
    await vi.advanceTimersByTimeAsync(2_000)
    await late
    const next = limited.query('SELECT 3')
    probe.release()
    await expect(Promise.all([first, next])).resolves.toHaveLength(2)
    await vi.advanceTimersByTimeAsync(5_000)
    await expect(limited.query('SELECT 4')).resolves.toEqual([])
    expect(probe.peak()).toBe(1)
  } finally {
    vi.useRealTimers()
  }
})

it('bounds server claims before they enter the background pool', async () => {
  const probe = concurrencyProbe(3)
  const server = createPushServer({ ...testPushConfig(), databasePoolMax: 6 }, probe.database, {
    fcmAccessToken: async () => 'token',
    fcmTransport: async () => ({ status: 200, body: '{}' })
  })
  const pending = server.worker.runDue()
  try {
    await probe.reached
    probe.release()
    await pending
  } finally {
    probe.release()
    await server.worker.stop()
  }
  expect(probe.peak()).toBe(3)
})
