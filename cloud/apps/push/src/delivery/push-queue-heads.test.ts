import { afterEach, expect, it, vi } from 'vitest'
import type { PushNotification } from '@orca-cloud/push-contract/send-messages'
import { DELIVERY_LEASE_MS, DurablePushStore } from './durable-push-store.js'
import {
  cleanupDurablePushFixtures,
  durablePushTestDatabaseUrl,
  fixture,
  notification,
  pauseAfter,
  within
} from './durable-push-store.test-fixture.js'
import { lockRegistration } from './push-queue-heads.js'
import {
  headSeqs,
  misplacedHeads,
  previousRevision,
  queueRows
} from './push-queue-heads.test-fixture.js'

afterEach(async () => {
  vi.restoreAllMocks()
  await cleanupDurablePushFixtures()
})

const dismissalOf = (alertSeq: number, seq: number): PushNotification => ({
  ...notification(seq, 'dismiss'),
  notificationId: notification(alertSeq).notificationId
})

async function queued(count: number) {
  const f = await fixture()
  for (let seq = 1; seq <= count; seq++) {
    await f.store.accept('host', 'phone', notification(seq))
    f.advance(1)
  }
  return f
}

it('marks only the first waiting row, and the next one when a send finishes', async () => {
  const { db, store, clock } = await queued(3)
  expect(await headSeqs(db)).toEqual([1])
  await store.finish((await store.claim())!)
  expect(await headSeqs(db)).toEqual([2])
  // A promoted row is marked with the time it became sendable, not the time it was queued.
  expect((await queueRows(db))[0]?.runnableAt).toBe(clock())
  await store.finish((await store.claim())!)
  await store.finish((await store.claim())!)
  expect(await queueRows(db)).toEqual([])
})

it('promotes the next row when a sent alert stays behind for its receipt', async () => {
  const { db, store } = await queued(2)
  const first = (await store.claim())!
  await store.finish(first, undefined, 'recipient-hash')
  expect(await headSeqs(db)).toEqual([2])
  expect(
    await db.query('SELECT state, runnable_at FROM push_delivery_batches WHERE batch_id = ?', [
      first.id
    ])
  ).toEqual([{ state: 'sent', runnable_at: null }])
  expect((await store.claim())?.notification.notificationSeq).toBe(2)
})

it('hands the mark to a due row while a retry waits, and back when that row is done', async () => {
  const { db, store, clock, advance } = await queued(1)
  await store.finish((await store.claim())!, 5000)
  expect(await queueRows(db)).toMatchObject([{ seq: 1, runnableAt: clock() + 5000 }])
  advance(1)
  await store.accept('host', 'phone', notification(2))
  expect(await headSeqs(db)).toEqual([2])
  await store.finish((await store.claim())!)
  expect(await headSeqs(db)).toEqual([1])
})

it('promotes the next row when a dismissal deletes the waiting head', async () => {
  const { db, store, advance } = await queued(1)
  await store.finish((await store.claim())!, 1000)
  advance(2000)
  await store.accept('host', 'phone', notification(2))
  expect(await headSeqs(db)).toEqual([1])
  advance(1)
  await store.accept('host', 'phone', dismissalOf(1, 3))
  expect(await queueRows(db)).toMatchObject([{ seq: 2 }, { seq: 3 }])
  expect(await headSeqs(db)).toEqual([2])
})

it('promotes the next row when a claim drops a retry its dismissal overtook', async () => {
  const { db, store, advance } = await queued(1)
  const inFlight = (await store.claim())!
  await store.accept('host', 'phone', dismissalOf(1, 2))
  expect(await headSeqs(db)).toEqual([1])
  await store.finish(inFlight, 1000)
  await store.finish((await store.claim())!)
  advance(1000)
  await store.accept('host', 'phone', notification(3))
  expect(await headSeqs(db)).toEqual([1])
  expect(await store.claim()).toBeNull()
  expect(await headSeqs(db)).toEqual([3])
})

it('keeps the mark on a row whose worker died until the row is sent', async () => {
  const { db, store, advance } = await queued(2)
  await store.claim()
  advance(DELIVERY_LEASE_MS)
  await store.accept('host', 'phone', notification(3))
  expect(await headSeqs(db)).toEqual([1])
  await store.finish((await store.claim())!)
  expect(await headSeqs(db)).toEqual([2])
})

it('promotes the live row behind a head that expired unsent', async () => {
  const { db, store, clock, advance } = await fixture()
  await store.accept('host', 'phone', { ...notification(1), expiresAt: clock() + 1000 })
  await store.accept('host', 'other', { ...notification(1), expiresAt: clock() + 1000 })
  advance(1)
  await store.accept('host', 'phone', notification(2))
  advance(1000)
  expect(await store.prune()).toEqual({ deleted: 2, saturated: false })
  expect(await headSeqs(db)).toEqual([2])
  expect(await queueRows(db, 'other')).toEqual([])
})

it('leaves an expired head to its worker while the lease lasts', async () => {
  const { db, store, clock, advance } = await fixture()
  await store.accept('host', 'phone', { ...notification(1), expiresAt: clock() + 1000 })
  advance(1)
  await store.accept('host', 'phone', notification(2))
  const leased = (await store.claim())!
  advance(2000)
  expect(await store.prune()).toEqual({ deleted: 0, saturated: false })
  expect(await headSeqs(db)).toEqual([1])
  await store.finish(leased)
  expect(await headSeqs(db)).toEqual([2])
})

it.skipIf(!durablePushTestDatabaseUrl)(
  'keeps an expired head it could not lock, so its successor is never stranded',
  async () => {
    const { db, store, clock, advance } = await fixture()
    await store.accept('host', 'phone', { ...notification(1), expiresAt: clock() + 1000 })
    advance(1)
    await store.accept('host', 'phone', notification(2))
    advance(1000)
    await db.transaction(async (tx) => {
      await lockRegistration(tx, 'phone')
      expect(await store.prune()).toEqual({ deleted: 0, saturated: false })
    })
    expect(await store.prune()).toEqual({ deleted: 1, saturated: false })
    expect(await headSeqs(db)).toEqual([2])
  }
)

it('marks rows the previous revision queued, and those behind heads it deleted', async () => {
  const { db, store, clock, advance } = await fixture()
  const previous = previousRevision(db, clock)
  await previous.insert('old-1', 'phone', notification(1))
  advance(1)
  await store.accept('host', 'phone', notification(2))
  expect(await headSeqs(db)).toEqual([1])
  const leased = (await store.claim())!
  await previous.finish(leased.id, leased.lease)
  expect(await headSeqs(db)).toEqual([])
  advance(1)
  // This revision still claims by due time, so an unmarked row is sent, and marked on the way.
  const second = (await store.claim())!
  expect(second.notification.notificationSeq).toBe(2)
  expect(await headSeqs(db)).toEqual([2])
})

it.skipIf(!durablePushTestDatabaseUrl)(
  'sees a row queued while the finish that would promote it was still waiting',
  async () => {
    const { db, store, clock } = await queued(1)
    const leased = (await store.claim())!
    // The accept has read an occupied queue and holds the registration lock.
    const paused = pauseAfter(db, 'SELECT EXISTS (SELECT 1 FROM push_delivery_batches')
    const accept = new DurablePushStore(paused.wrapped, clock).accept(
      'host',
      'phone',
      notification(2)
    )
    await paused.atCandidate
    const finish = store.finish(leased)
    await expect(within(finish, 200)).rejects.toThrow('claim_blocked')
    paused.release()
    await Promise.all([accept, finish])
    expect(await headSeqs(db)).toEqual([2])
  }
)

it('keeps one correct mark per registration through concurrent accept, dismiss, claim, finish and prune', async () => {
  const { db, clock, advance } = await fixture({ poolMax: 8 })
  const stores = Array.from({ length: 3 }, () => new DurablePushStore(db, clock))
  // A deadlock would otherwise pass unseen, since the database layer retries it.
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  let random = 7
  const next = (below: number): number =>
    (random = (random * 1_103_515_245 + 12_345) % 2_147_483_648) % below
  let seq = 0
  const flying = new Set<string>()
  for (let round = 0; round < 40; round++) {
    await Promise.all(
      Array.from({ length: 8 }, async () => {
        const store = stores[next(3)]!
        const phone = `phone-${next(3)}`
        const action = next(8)
        if (action < 3) {
          return void (await store.accept('host', phone, notification(++seq)))
        }
        if (action === 3 && seq > 0) {
          return void (await store.accept('host', phone, dismissalOf(1 + next(seq), ++seq)))
        }
        if (action === 4) {
          return void (await store.prune())
        }
        const delivery = await store.claim()
        if (!delivery) {
          return
        }
        expect(flying.has(delivery.registrationId)).toBe(false)
        flying.add(delivery.registrationId)
        await new Promise((resolve) => setTimeout(resolve, next(3)))
        flying.delete(delivery.registrationId)
        await store.finish(delivery, action === 5 ? 1000 : undefined)
      })
    )
    expect(await misplacedHeads(db, clock())).toEqual([])
    advance(next(700))
  }
  expect(warn.mock.calls.filter(([line]) => String(line).includes('40P01'))).toEqual([])
})
