import { afterEach, expect, it } from 'vitest'
import type { CloudDatabase as PushDatabase } from '@orca-cloud/cloud-database/cloud-database'
import {
  cleanupDurablePushFixtures,
  durablePushTestDatabaseUrl,
  fixture,
  notification,
  within
} from '../delivery/durable-push-store.test-fixture.js'
import { DurablePushStore } from '../delivery/durable-push-store.js'
import { limitPushDatabaseConcurrency } from './push-background-database.js'
import { pushConnectionLimits, sharePushConnections } from './push-connection-shares.js'

afterEach(cleanupDurablePushFixtures)

const hang = 'SELECT hang'

// A pool of `poolMax` connections, first come first served; a hung statement keeps its connection.
function pooledDatabase(poolMax: number) {
  const held = { count: 0 }
  const released = Promise.withResolvers<void>()
  const connection: PushDatabase = {
    dialect: 'postgres',
    query: async (sql) => {
      if (sql === hang) {
        held.count++
        await released.promise
        held.count--
      }
      return []
    },
    transaction: (operation) => operation(connection),
    lockQuotaScope: async () => undefined,
    tryLockScope: async () => true,
    tryLockSharedScope: async () => true,
    afterCommit: () => undefined,
    close: async () => undefined
  }
  const database = limitPushDatabaseConcurrency(connection, poolMax)
  return { database, held, release: () => released.resolve() }
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

it.each([
  [1, { requests: 1, background: 1, housekeeping: 1 }],
  [2, { requests: 1, background: 1, housekeeping: 1 }],
  [4, { requests: 3, background: 3, housekeeping: 2 }],
  [6, { requests: 4, background: 4, housekeeping: 3 }],
  [10, { requests: 6, background: 6, housekeeping: 3 }]
])('splits a pool of %i', (poolMax, limits) => {
  expect(pushConnectionLimits(poolMax)).toEqual(limits)
})

it('keeps four of ten connections for requests while background work hangs', async () => {
  const pool = pooledDatabase(10)
  const { requests, completions, housekeeping } = sharePushConnections(pool.database, 10)
  const background = Array.from({ length: 24 }, (_, index) =>
    (index % 2 ? completions : housekeeping).query(hang)
  )
  await settle()
  expect(pool.held.count).toBe(6)
  const hungRequests = Array.from({ length: 3 }, () => requests.fresh.query(hang))
  await settle()
  expect(pool.held.count).toBe(9)
  await expect(within(requests.fresh.query('SELECT 1'), 1_000)).resolves.toEqual([])
  pool.release()
  await Promise.all([...background, ...hungRequests])
})

it('completes a delivery while every claim, prune and request connection hangs', async () => {
  const pool = pooledDatabase(10)
  const { requests, completions, housekeeping } = sharePushConnections(pool.database, 10)
  const hung = [
    ...Array.from({ length: 20 }, () => housekeeping.query(hang)),
    ...Array.from({ length: 20 }, () => requests.fresh.query(hang))
  ]
  await settle()
  expect(pool.held.count).toBe(9)
  await expect(within(completions.query('SELECT 1'), 1_000)).resolves.toEqual([])
  pool.release()
  await Promise.all(hung)
})

it.each([1, 2])('keeps every kind of work moving on a pool of %i', async (poolMax) => {
  const pool = pooledDatabase(poolMax)
  const { requests, completions, housekeeping } = sharePushConnections(pool.database, poolMax)
  const work = [requests.fresh, completions, housekeeping].flatMap((database) =>
    Array.from({ length: 5 }, () => database.transaction((tx) => tx.query('SELECT 1')))
  )
  await expect(within(Promise.all(work), 1_000)).resolves.toHaveLength(15)
})

it.skipIf(!durablePushTestDatabaseUrl)(
  'deletes a finished delivery on PostgreSQL while claims and requests hold their connections',
  async () => {
    const { db, clock } = await fixture({ poolMax: 10 })
    const { requests, completions, housekeeping } = sharePushConnections(db, 10)
    const store = new DurablePushStore(requests.fresh, clock, completions, housekeeping)
    await store.accept('host', 'phone', notification(1))
    const delivery = await store.claim()
    const released = Promise.withResolvers<void>()
    const holding = { count: 0 }
    const hold = (database: PushDatabase) =>
      database.transaction(async (tx) => {
        await tx.query('SELECT 1')
        holding.count++
        await released.promise
      })
    const held = [
      ...Array.from({ length: 6 }, () => hold(housekeeping)),
      ...Array.from({ length: 6 }, () => hold(requests.fresh))
    ]
    try {
      await expect.poll(() => holding.count).toBe(9)
      await within(store.renew(delivery!), 1_000)
      await within(store.finish(delivery!), 1_000)
    } finally {
      released.resolve()
      await Promise.all(held)
    }
    expect(await store.pendingCount('phone')).toBe(0)
  }
)
