import { afterEach, expect, it } from 'vitest'
import { PUSH_LIMITS } from '@orca-cloud/push-contract/push-limits'
import { DELIVERY_LEASE_MS, DurablePushStore } from './durable-push-store.js'
import {
  CANDIDATE_SQL,
  cleanupDurablePushFixtures,
  durablePushTestDatabaseUrl,
  fixture,
  notification,
  pauseAfter,
  within
} from './durable-push-store.test-fixture.js'
import { SWEEP_INTERVAL_MS } from './push-queue-claim.js'
import { registrationLockKey } from './push-queue-heads.js'
import { REPAIR_REGISTRATIONS } from './push-queue-repair.js'
import {
  claimByDueTime,
  headSeqs,
  previousRevision,
  watchQueries
} from './push-queue-heads.test-fixture.js'

afterEach(cleanupDurablePushFixtures)

const UNMARK = 'UPDATE push_delivery_batches SET runnable_at = NULL WHERE registration_id = ?'

it('sends a promoted row at once, though it was queued before the last scan', async () => {
  const { store, advance } = await fixture()
  await store.accept('host', 'phone', notification(1))
  advance(1)
  await store.accept('host', 'phone', notification(2))
  const first = (await store.claim())!
  advance(5 * SWEEP_INTERVAL_MS)
  expect(await store.claim()).toBeNull()
  await store.finish(first)
  expect((await store.claim())?.notification.notificationSeq).toBe(2)
})

it('counts a wait from when the phone could first be served, not from when the row was queued', async () => {
  const { store, advance } = await fixture()
  await store.accept('host', 'phone', notification(1))
  await store.accept('host', 'phone', notification(2))
  advance(4000)
  const first = (await store.claim())!
  expect(first.waitedMs).toBe(4000)
  advance(20_000)
  await store.finish(first)
  advance(200)
  const second = (await store.claim())!
  expect(second.waitedMs).toBe(200)
  await store.finish(second, 5000)
  advance(5000 + 300)
  expect(await store.claim()).toMatchObject({ id: second.id, waitedMs: 300 })
})

it('starts scans at the oldest waiting row, and sweeps the whole window once a second', async () => {
  const { db, clock, advance } = await fixture()
  const starts: number[] = []
  const store = new DurablePushStore(
    watchQueries(db, (sql, params) => {
      if (sql.startsWith(CANDIDATE_SQL)) {
        starts.push(clock() - Number(params[0]))
      }
    }),
    clock
  )
  expect(await store.claim()).toBeNull()
  expect(await store.claim()).toBeNull()
  await store.accept('host', 'phone-a', notification(1))
  await store.accept('host', 'phone-b', notification(2))
  advance(SWEEP_INTERVAL_MS + 500)
  await store.claim()
  advance(100)
  // phone-b was still waiting when the sweep read it, so the next scan has to reach back to it.
  expect((await store.claim())?.registrationId).toMatch(/phone-[ab]/)
  expect(starts).toEqual([300_000, 1000, 300_000, SWEEP_INTERVAL_MS + 600])
})

it.skipIf(!durablePushTestDatabaseUrl)(
  'steps over phones that other claims hold, in one scan and locking no others',
  async () => {
    const { db, store, clock, advance } = await fixture({ poolMax: 6 })
    for (const phone of ['a', 'b', 'c', 'd']) {
      await store.accept('host', phone, notification(phone.charCodeAt(0)))
      advance(1)
    }
    const first = pauseAfter(db)
    const claims = [new DurablePushStore(first.wrapped, clock).claim()]
    await first.atCandidate
    const second = pauseAfter(db)
    claims.push(new DurablePushStore(second.wrapped, clock).claim())
    await second.atCandidate
    try {
      let scans = 0
      const watched = watchQueries(db, (sql) => {
        if (sql.startsWith(CANDIDATE_SQL)) {
          scans++
        }
      })
      const third = await within(new DurablePushStore(watched, clock).claim(), 2000)
      expect(third?.registrationId).toBe('c')
      expect(scans).toBe(1)
      expect((await within(store.claim(), 2000))?.registrationId).toBe('d')
    } finally {
      first.release()
      second.release()
    }
    expect((await Promise.all(claims)).map((claim) => claim?.registrationId)).toEqual(['a', 'b'])
  }
)

it.skipIf(!durablePushTestDatabaseUrl)('locks only the phone it takes', async () => {
  const { db, store, clock, advance } = await fixture()
  for (const phone of ['a', 'b', 'c']) {
    await store.accept('host', phone, notification(phone.charCodeAt(0)))
    advance(1)
  }
  const paused = pauseAfter(db)
  const claim = new DurablePushStore(paused.wrapped, clock).claim()
  await paused.atCandidate
  try {
    await db.transaction(async (tx) => {
      expect(await tx.tryLockScope(registrationLockKey('a'))).toBe(false)
      expect(await tx.tryLockScope(registrationLockKey('b'))).toBe(true)
      expect(await tx.tryLockScope(registrationLockKey('c'))).toBe(true)
    })
  } finally {
    paused.release()
  }
  expect((await claim)?.registrationId).toBe('a')
})

it('repairs registrations left without a mark, a bounded slice at a time', async () => {
  const { db, store, clock, advance } = await fixture()
  const previous = previousRevision(db, clock)
  const phones = Array.from(
    { length: REPAIR_REGISTRATIONS + 20 },
    (_, index) => `phone-${String(index).padStart(4, '0')}`
  )
  // Every phone has a healthy head and a row waiting behind it, except the last one.
  await db.transaction(async (tx) => {
    for (const phone of phones) {
      const rows = previousRevision(tx, clock)
      await rows.insert(`${phone}-1`, phone, notification(1))
      await rows.insert(`${phone}-2`, phone, notification(2))
    }
    await tx.query(
      `UPDATE push_delivery_batches SET runnable_at = due_at WHERE batch_id LIKE '%-1' AND registration_id <> ?`,
      [phones.at(-1)]
    )
  })
  await previous.insert('lone', 'zz-phone', notification(1))
  await store.repairHeads()
  expect(await headSeqs(db, 'zz-phone')).toEqual([])
  await store.repairHeads()
  expect(await headSeqs(db, 'zz-phone')).toEqual([1])
  expect(await headSeqs(db, phones.at(-1))).toEqual([1])
  // The next pass starts over.
  await db.query(UNMARK, [phones[0]])
  advance(1)
  await store.repairHeads()
  expect(await headSeqs(db, phones[0])).toHaveLength(1)
})

it('repairs a live row stuck behind an expired head without waiting for a prune', async () => {
  const { store, clock, advance } = await fixture()
  await store.accept('host', 'phone', { ...notification(1), expiresAt: clock() + 1000 })
  advance(1)
  await store.accept('host', 'phone', notification(2))
  advance(1000)
  expect(await store.claim()).toBeNull()
  await store.repairHeads()
  expect((await store.claim())?.notification.notificationSeq).toBe(2)
})

it('will not lease a marked row while another row of the phone is out for delivery', async () => {
  const { db, store, advance, clock } = await fixture()
  await store.accept('host', 'phone', notification(1))
  advance(1)
  await store.accept('host', 'phone', notification(2))
  // A release that does not keep the marks leased the unmarked row.
  await db.query(
    "UPDATE push_delivery_batches SET lease_token = 'other', lease_until = ? WHERE runnable_at IS NULL",
    [clock() + DELIVERY_LEASE_MS]
  )
  expect(await store.claim()).toBeNull()
  advance(DELIVERY_LEASE_MS)
  expect((await store.claim())?.notification.notificationSeq).toBe(1)
})

it.skipIf(!durablePushTestDatabaseUrl)(
  'leases a phone once when the previous release has locked its row but not yet the phone',
  async () => {
    const { db, store, clock } = await fixture()
    await store.accept('host', 'phone', notification(1))
    let current: ReturnType<typeof store.claim> | undefined
    const previous = await claimByDueTime(db, clock(), async () => {
      current = store.claim()
      // This claim now holds the phone and waits for the row, which the other must let go of.
      await expect(within(current, 200)).rejects.toThrow('claim_blocked')
    })
    expect(previous).toBeNull()
    expect((await current)?.notification.notificationSeq).toBe(1)
    expect(await claimByDueTime(db, clock())).toBeNull()
  }
)

it.skipIf(!durablePushTestDatabaseUrl)(
  'skips a phone the previous release is leasing',
  async () => {
    const { db, store, clock } = await fixture()
    await store.accept('host', 'phone', notification(1))
    await store.accept('host', 'other', notification(1))
    const paused = pauseAfter(db, 'UPDATE push_delivery_batches SET lease_token')
    const previous = claimByDueTime(paused.wrapped, clock())
    await paused.atCandidate
    try {
      expect(await within(store.claim(), 2_000)).not.toBeNull()
      expect(await within(store.claim(), 2_000)).toBeNull()
    } finally {
      paused.release()
    }
    expect(await previous).not.toBeNull()
    expect(await store.claim()).toBeNull()
  }
)

it.skipIf(!durablePushTestDatabaseUrl)(
  'gives way to a worker that renews its lapsed lease mid-claim',
  async () => {
    const { db, store, clock, advance } = await fixture()
    await store.accept('host', 'phone', notification(1))
    const slow = (await store.claim())!
    advance(DELIVERY_LEASE_MS)
    const paused = pauseAfter(db)
    const claim = new DurablePushStore(paused.wrapped, clock).claim()
    await paused.atCandidate
    await store.renew(slow)
    paused.release()
    expect(await claim).toBeNull()
    await store.finish(slow)
    expect(await store.pendingCount('phone')).toBe(0)
  }
)

// The previous revision saves without the registration lock, so it can do so in the middle of a claim.
async function savedMidClaim(
  save: (
    previous: ReturnType<typeof previousRevision>,
    id: string,
    lease: string
  ) => Promise<unknown>
) {
  const f = await fixture()
  await f.store.accept('host', 'phone', notification(1))
  const slow = (await f.store.claim())!
  f.advance(DELIVERY_LEASE_MS)
  const paused = pauseAfter(f.db)
  const claim = new DurablePushStore(paused.wrapped, f.clock).claim()
  await paused.atCandidate
  await save(previousRevision(f.db, f.clock), slow.id, slow.lease)
  paused.release()
  return { ...f, claimed: await claim }
}

it.skipIf(!durablePushTestDatabaseUrl)(
  'does not send again an alert the previous revision saves as sent mid-claim',
  async () => {
    const { db, claimed } = await savedMidClaim((previous, id, lease) =>
      previous.finishForReceipt(id, lease)
    )
    expect(claimed).toBeNull()
    expect(await db.query('SELECT state, lease_token FROM push_delivery_batches')).toEqual([
      { state: 'sent', lease_token: null }
    ])
  }
)

it.skipIf(!durablePushTestDatabaseUrl)(
  'keeps the receipt of an alert dismissed and saved as sent mid-claim',
  async () => {
    const { db, store, clock, advance } = await fixture()
    await store.accept('host', 'phone', notification(1))
    const slow = (await store.claim())!
    advance(DELIVERY_LEASE_MS)
    const paused = pauseAfter(db)
    const claim = new DurablePushStore(paused.wrapped, clock).claim()
    await paused.atCandidate
    await previousRevision(db, clock).finishForReceipt(slow.id, slow.lease)
    await db.query(
      `INSERT INTO push_dismissed_events(host_fingerprint, notification_epoch, notification_id, notification_seq, created_at)
      VALUES ('host', 'epoch', 'notification-1', 1, ?)`,
      [clock()]
    )
    paused.release()
    expect(await claim).toBeNull()
    expect(await db.query('SELECT batch_id, state FROM push_delivery_batches')).toEqual([
      { batch_id: slow.id, state: 'sent' }
    ])
  }
)

it.skipIf(!durablePushTestDatabaseUrl)(
  'does not send early a retry the previous revision postpones mid-claim',
  async () => {
    const { store, advance, claimed } = await savedMidClaim((previous, id, lease) =>
      previous.postpone(id, lease, 5000)
    )
    expect(claimed).toBeNull()
    advance(4999)
    expect(await store.claim()).toBeNull()
    advance(SWEEP_INTERVAL_MS)
    expect((await store.claim())?.attempts).toBe(2)
  }
)

it.skipIf(!durablePushTestDatabaseUrl)(
  'reads few blocks per claim while an old transaction keeps finished rows from being cleaned up',
  async () => {
    const { db, clock, advance } = await fixture()
    const reader = Promise.withResolvers<void>()
    const reading = Promise.withResolvers<void>()
    const old = db.transaction(async (tx) => {
      await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
      await tx.query('SELECT 1 FROM push_events')
      reading.resolve()
      await reader.promise
    })
    await reading.promise
    try {
      await db.query(
        `INSERT INTO push_delivery_batches(batch_id, host_fingerprint, registration_id, kind, payload_json, state, due_at, expires_at, lease_until, attempts, created_at, runnable_at)
        SELECT 'done-' || n, 'host', 'phone-' || n, 'alert', repeat('x', 600), 'pending', ?::bigint + n, ?::bigint + 300000, 0, 0, ?::bigint + n, ?::bigint + n FROM generate_series(1, 3000) n`,
        Array.from({ length: 4 }, clock)
      )
      await db.query('DELETE FROM push_delivery_batches')
      advance(3000 + 2 * SWEEP_INTERVAL_MS)
      let scan: [string, unknown[]] | undefined
      const store = new DurablePushStore(
        watchQueries(db, (sql, params) => {
          if (sql.startsWith(CANDIDATE_SQL)) {
            scan = [sql, params]
          }
        }),
        clock
      )
      const blocks = async (): Promise<number> => {
        await store.claim()
        const plan = await db.query(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON, COSTS) ${scan![0]} /* returning */`,
          scan![1]
        )
        const [root] = plan[0]!['QUERY PLAN'] as { Plan: Record<string, number> }[]
        return root!.Plan['Shared Hit Blocks']! + root!.Plan['Shared Read Blocks']!
      }
      expect(await blocks()).toBeGreaterThan(100)
      expect(await blocks()).toBeLessThan(20)
    } finally {
      reader.resolve()
      await old
    }
  }
)

// Only the TTL term keeps a sweep off an unpruned backlog; expires_at is not in the index.
it('never scans rows due before the notification TTL window', async () => {
  const { db, store, clock } = await fixture()
  const stale = clock() - PUSH_LIMITS.notificationTtlSeconds * 1000 - 1
  const insert = `INSERT INTO push_delivery_batches(batch_id, host_fingerprint, registration_id, kind, payload_json, state, due_at, expires_at, lease_until, attempts, created_at, runnable_at)
    VALUES (?, 'host', ?, 'alert', ?, 'pending', ?, ?, 0, 0, ?, ?)`
  // One unpruned backlog row, and one whose expires_at alone would admit it.
  await db.query(insert, [
    'backlog',
    'phone-a',
    JSON.stringify(notification(1)),
    stale,
    stale,
    stale,
    stale
  ])
  await db.query(insert, [
    'past-ttl',
    'phone-b',
    JSON.stringify(notification(2)),
    stale,
    clock() + 60_000,
    stale,
    stale
  ])
  await store.accept('host', 'phone-c', notification(3))
  expect((await store.claim())?.registrationId).toBe('phone-c')
  // A scan that reached this row would have found it unsendable and taken its mark.
  expect(await headSeqs(db, 'phone-b')).toEqual([2])
})

it('frees a device held by a crashed worker once its lease lapses', async () => {
  const { db, store, clock, advance } = await fixture()
  await store.accept('host', 'phone', notification(1))
  advance(1)
  await store.accept('host', 'phone', notification(2))
  const crashed = (await new DurablePushStore(db, clock).claim())!
  advance(DELIVERY_LEASE_MS - 1)
  expect(await store.claim()).toBeNull()
  // The next sweep finds it, at most a second later.
  advance(SWEEP_INTERVAL_MS)
  const reclaimed = (await store.claim())!
  expect(reclaimed.id).toBe(crashed.id)
  expect(reclaimed.attempts).toBe(2)
  await store.finish(reclaimed)
  expect((await store.claim())?.notification.notificationSeq).toBe(2)
})
