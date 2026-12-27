import { createHash } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { PUSH_LIMITS } from '@orca-cloud/push-contract/push-limits'
import { DurablePushStore } from './durable-push-store.js'
import {
  cleanupDurablePushFixtures,
  durablePushTestDatabaseUrl,
  fixture,
  notification,
  within
} from './durable-push-store.test-fixture.js'
import { registrationLockKey } from './push-queue-heads.js'
import { watchQueries } from './push-queue-heads.test-fixture.js'

afterEach(cleanupDurablePushFixtures)

it.skipIf(!durablePushTestDatabaseUrl)(
  'saves an alert in three statements after the host lock',
  async () => {
    const { db, clock, advance } = await fixture()
    const statements: string[] = []
    const store = new DurablePushStore(
      watchQueries(db, (sql) => statements.push(sql)),
      clock
    )
    expect(await store.accept('host', 'phone', notification(1))).toMatchObject({ status: 'queued' })
    advance(1)
    expect(await store.accept('host', 'phone', notification(2))).toMatchObject({ status: 'queued' })
    expect(statements).toHaveLength(6)
    const saved = await db.query(
      'SELECT kind, state, runnable_at IS NOT NULL AS marked FROM push_delivery_batches ORDER BY runnable_at'
    )
    expect(saved).toEqual([
      { kind: 'alert', state: 'pending', marked: true },
      { kind: 'alert', state: 'pending', marked: false }
    ])
  }
)

it('adds a second phone to an event, once, without counting it against the quota', async () => {
  const { db, store } = await fixture()
  for (const phone of ['a', 'b', 'a', 'b']) {
    expect(await store.accept('host', phone, notification(1))).toMatchObject({ status: 'queued' })
  }
  expect(
    await store.accept('host', 'c', { ...notification(1), agentState: 'needs-input' })
  ).toMatchObject({
    status: 'error'
  })
  const [total] = await db.query(
    'SELECT (SELECT COUNT(*) FROM push_events) AS events, (SELECT COUNT(*) FROM push_event_recipients) AS recipients, (SELECT COUNT(*) FROM push_delivery_batches) AS batches'
  )
  expect([total?.events, total?.recipients, total?.batches].map(Number)).toEqual([1, 2, 2])
})

it('at the quota, refuses new events but still answers for saved ones', async () => {
  const { db, store } = await fixture()
  for (let seq = 1; seq <= PUSH_LIMITS.hostEventsPerWindow; seq++) {
    await store.accept('host', 'phone', notification(seq))
  }
  const over = notification(PUSH_LIMITS.hostEventsPerWindow + 1)
  expect(await store.accept('host', 'phone', over)).toMatchObject({ status: 'rate_limited' })
  expect(await store.accept('host', 'phone', notification(1))).toMatchObject({ status: 'queued' })
  expect(await store.accept('host', 'other-phone', notification(1))).toMatchObject({
    status: 'queued'
  })
  // An event the previous revision saved has another ID, but its phone already has the alert.
  await db.query(
    "UPDATE push_events SET event_id = 'previous' WHERE event_id = (SELECT MIN(event_id) FROM push_events)"
  )
  for (let seq = 1; seq <= PUSH_LIMITS.hostEventsPerWindow; seq++) {
    expect(await store.accept('host', 'phone', notification(seq))).toMatchObject({
      status: 'queued'
    })
  }
  expect(await store.accept('other-host', 'phone', over)).toMatchObject({ status: 'queued' })
})

it('counts an event once when it comes again after an earlier revision saved it', async () => {
  const { db, store } = await fixture()
  const limit = PUSH_LIMITS.hostEventsPerWindow
  const eventId = (seq: number, ...tag: string[]) =>
    createHash('sha256')
      .update(JSON.stringify([...tag, 'host', 'alert', 'epoch', seq]))
      .digest('hex')
  for (let seq = 1; seq < limit; seq++) {
    await store.accept('host', 'phone', notification(seq))
    const earlier = seq % 2 ? eventId(seq) : eventId(seq, 'without-text')
    const [renamed] = await db.query(
      "UPDATE push_events SET event_id = ?, fingerprint = 'theirs' WHERE event_id = ?",
      [earlier, eventId(seq, 'without-ids')]
    )
    expect(renamed?.changes).toBe(1)
  }
  for (const [phone, seq] of [
    ['phone', 1],
    ['phone', 2],
    ['other-phone', 3],
    ['other-phone', 4]
  ] as const) {
    expect(await store.accept('host', phone, notification(seq))).toMatchObject({
      status: 'queued'
    })
  }
  const [events] = await db.query('SELECT COUNT(*) AS total FROM push_events')
  expect(Number(events?.total)).toBe(limit - 1)
  expect(await store.accept('host', 'phone', notification(limit))).toMatchObject({
    status: 'queued'
  })
  expect(await store.accept('host', 'phone', notification(limit + 1))).toMatchObject({
    status: 'rate_limited'
  })
  expect(await store.accept('host', 'other-phone', notification(1))).toMatchObject({
    status: 'queued'
  })
})

it('counts an alert that was already dismissed, and queues nothing for it', async () => {
  const { db, store } = await fixture()
  const dismissal = { ...notification(5, 'dismiss'), notificationId: 'same' }
  expect(await store.accept('host', 'phone', dismissal)).toMatchObject({ status: 'queued' })
  const earlier = { ...notification(4), notificationId: 'same' }
  expect(await store.accept('host', 'phone', earlier)).toMatchObject({ status: 'queued' })
  const kinds = async (table: string) =>
    (await db.query(`SELECT kind FROM ${table} ORDER BY kind`)).map((row) => row.kind)
  expect(await kinds('push_delivery_batches')).toEqual(['dismiss'])
  expect(await kinds('push_events')).toEqual(['alert', 'dismiss'])
  const later = { ...notification(6), notificationId: 'same' }
  expect(await store.accept('host', 'phone', later)).toMatchObject({ status: 'queued' })
  expect(await kinds('push_delivery_batches')).toEqual(['alert', 'dismiss'])
})

it.skipIf(!durablePushTestDatabaseUrl)(
  'sees a queue change that commits while it waits for the phone',
  async () => {
    const { db, store, clock } = await fixture()
    await store.accept('host', 'phone', notification(1))
    const gate = Promise.withResolvers<void>()
    const holding = Promise.withResolvers<void>()
    const holder = db.transaction(async (tx) => {
      await tx.lockQuotaScope(registrationLockKey('phone'))
      await tx.query('DELETE FROM push_delivery_batches')
      holding.resolve()
      await gate.promise
    })
    await holding.promise
    const accepting = new DurablePushStore(db, clock).accept('other-host', 'phone', notification(2))
    await vi.waitFor(async () => {
      const waiting = await db.query(
        "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event = 'advisory' AND query LIKE '%push_event_recipients%'"
      )
      expect(waiting).toHaveLength(1)
    })
    gate.resolve()
    await holder
    expect(await within(accepting, 2000)).toMatchObject({ status: 'queued' })
    // The queue emptied during the wait, so the new row has to be the marked one.
    expect((await store.claim())?.notification.notificationSeq).toBe(2)
  }
)

it.skipIf(!durablePushTestDatabaseUrl)(
  'answers repeated and refused sends while their phone is locked',
  async () => {
    const { db, store, clock } = await fixture()
    for (let seq = 1; seq <= PUSH_LIMITS.hostEventsPerWindow; seq++) {
      await store.accept('host', 'phone', notification(seq))
    }
    const over = notification(PUSH_LIMITS.hostEventsPerWindow + 1)
    await db.transaction(async (tx) => {
      await tx.lockQuotaScope(registrationLockKey('phone'))
      for (const [host, send, status] of [
        ['host', notification(1), 'queued'],
        ['host', { ...notification(1), agentState: 'needs-input' }, 'error'],
        ['host', over, 'rate_limited'],
        ['other-host', { ...over, expiresAt: clock() }, 'error']
      ] as const) {
        expect(await within(store.accept(host, 'phone', send), 500)).toMatchObject({ status })
      }
    })
  }
)

it('restores an event that cleanup removed before its recipient', async () => {
  const { db, store } = await fixture()
  await store.accept('host', 'phone', notification(1))
  await db.query('DELETE FROM push_events')
  expect(await store.accept('host', 'phone', notification(1))).toMatchObject({ status: 'queued' })
  const changed = { ...notification(1), agentState: 'needs-input' as const }
  expect(await store.accept('host', 'phone', changed)).toMatchObject({ status: 'error' })
  expect(await store.pendingCount('phone')).toBe(1)
})
