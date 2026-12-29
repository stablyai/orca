import { afterEach, expect, it } from 'vitest'
import { cleanupDurablePushFixtures, fixture } from '../delivery/durable-push-store.test-fixture.js'
import { PushHostSessionStore } from './host-session-store.js'
import { VerifiedSessionCache } from './verified-session-cache.js'

afterEach(cleanupDurablePushFixtures)

const DAY_MS = 24 * 60 * 60_000
const UNKNOWN = { ok: false, reason: 'unknown_session' }

it('rejects a replaced session at once here and within five minutes on other instances', async () => {
  const { db, clock, advance } = await fixture()
  const here = new PushHostSessionStore(db, clock)
  const elsewhere = new PushHostSessionStore(db, clock)
  const old = await here.create('host')
  const other = await here.create('other-host')
  for (const store of [here, elsewhere]) {
    expect(await store.resolve(old.sessionToken)).toMatchObject({ ok: true })
    expect(await store.resolve(other.sessionToken)).toMatchObject({ ok: true })
  }

  const replacement = await here.create('host')
  expect(here.resolveCached(old.sessionToken)).toBeNull()
  expect(await here.resolve(old.sessionToken)).toEqual(UNKNOWN)
  expect(here.resolveCached(other.sessionToken)).toMatchObject({ hostFingerprint: 'other-host' })
  expect(await here.resolve(replacement.sessionToken)).toMatchObject({ hostFingerprint: 'host' })

  advance(299_999)
  expect(await elsewhere.resolve(old.sessionToken)).toMatchObject({ ok: true })
  advance(1)
  expect(elsewhere.resolveCached(old.sessionToken)).toBeNull()
  expect(await elsewhere.resolve(old.sessionToken)).toEqual(UNKNOWN)
})

it('does not cache a session that was replaced while its lookup was in flight', async () => {
  const { db, clock } = await fixture()
  let hold: Promise<void> | undefined
  let didRead: (() => void) | undefined
  const store = new PushHostSessionStore(
    {
      dialect: db.dialect,
      query: async (sql, params) => {
        const rows = await db.query(sql, params)
        didRead?.()
        await hold
        return rows
      },
      transaction: (operation) => db.transaction(operation),
      lockQuotaScope: (key) => db.lockQuotaScope(key),
      tryLockScope: (key) => db.tryLockScope(key),
      tryLockSharedScope: (key) => db.tryLockSharedScope(key),
      afterCommit: (fn) => db.afterCommit(fn),
      close: () => db.close()
    },
    clock
  )
  const old = await store.create('host')
  let release!: () => void
  hold = new Promise((resolve) => (release = resolve))
  const read = new Promise<void>((resolve) => (didRead = resolve))
  const inFlight = store.resolve(old.sessionToken)
  await read
  await store.create('host')
  release()

  expect(await inFlight).toMatchObject({ ok: true })
  expect(await store.resolve(old.sessionToken)).toEqual(UNKNOWN)
})

it('enforces the session expiry on a cached session', async () => {
  const { db, clock, advance } = await fixture()
  const store = new PushHostSessionStore(db, clock)
  const { sessionToken } = await store.create('host')
  advance(DAY_MS - 1_000)
  expect(await store.resolve(sessionToken)).toMatchObject({ ok: true })
  advance(1_000)
  expect(store.resolveCached(sessionToken)).toMatchObject({ ok: true })
  advance(1)
  expect(store.resolveCached(sessionToken)).toBeNull()
  expect(await store.resolve(sessionToken)).toEqual({ ok: false, reason: 'session_expired' })
})

it('does not remember an unknown session', async () => {
  const { db, clock } = await fixture()
  const store = new PushHostSessionStore(db, clock)
  const { sessionToken } = await store.create('host')
  await db.query("UPDATE push_sessions SET token_hash = 'moved-' || token_hash")
  expect(await store.resolve(sessionToken)).toEqual(UNKNOWN)
  await db.query("UPDATE push_sessions SET token_hash = REPLACE(token_hash, 'moved-', '')")
  expect(await store.resolve(sessionToken)).toMatchObject({ ok: true })
})

it('evicts the oldest session beyond the entry bound', async () => {
  const cache = new VerifiedSessionCache(() => 0, 2)
  for (const host of ['a', 'b', 'c']) {
    await cache.fill(`hash-${host}`, async () => ({
      ok: true as const,
      hostFingerprint: host,
      expiresAt: 1
    }))
  }
  expect(cache.get('hash-a')).toBeNull()
  expect(cache.get('hash-b')).toMatchObject({ hostFingerprint: 'b' })
  expect(cache.get('hash-c')).toMatchObject({ hostFingerprint: 'c' })
})
