import { afterEach, describe, expect, it, vi } from 'vitest'
import { harness, closeHarnesses, expectRefused, expectBusy, type Harness } from './test-fixtures/edge-dormant-move-harness.js'
import { RETIRING, OTHER, HOST, INCARNATION, TTL } from './test-fixtures/edge-dormant-move-fixtures.js'
import { EDGE_CELL_ID } from './edge-relay.js'

vi.mock('./admin-token-verifier.js', () => ({
  createAdminTokenVerifier: () => async (token: string) => token === 'deploy-token',
  createReadOnlyAdminTokenVerifier: () => async () => false,
  createRegionalRehomeControlApplyTokenVerifier: () => async () => false,
  createRegionalRehomeRuntimeTokenVerifier: () => async () => false,
  createRegionalRehomeTokenVerifier: () => async () => false,
  createRuntimeTokenVerifier: () => async () => false
}))

import { createRelayApp } from './app.js'

afterEach(closeHarnesses)

const MINUTE = 60_000

// A committed fence on the source as fence-cell leaves it, attested at the harness clock.
async function fence(h: Harness, incarnation = INCARNATION) {
  const now = h.clock.now
  const expiresAt = now + 5 * MINUTE
  await h.database.query(
    `INSERT INTO relay_cell_fence_attempts
     (attempt_id, environment, cell_id, cell_incarnation, mig_name, instance_group,
      generation_identity, fence_commit, plan_sha256, created_at, expires_at, completed_at)
     VALUES ('attempt-1', 'test', ?, ?, 'mig', 'group', 'generation', 'commit', 'plan', ?, ?, ?)`,
    [RETIRING.id, incarnation, now, expiresAt, now]
  )
  for (const table of ['relay_cell_fences', 'relay_cell_committed_fences']) {
    await h.database.query(
      `INSERT INTO ${table} (cell_id, ${table === 'relay_cell_fences' ? '' : 'attempt_id, '}cell_incarnation, attested_at, expires_at)
       VALUES (?, ${table === 'relay_cell_fences' ? '' : `'attempt-1', `}?, ?, ?)`,
      [RETIRING.id, incarnation, now, expiresAt]
    )
  }
}

// The source as a fenced GCE cell at size 0: disabled, its last heartbeat `silentMs` old, its
// feed unanswered. `fenced: false` leaves the fence out.
async function deadSource(options: { reserve?: boolean; silentMs?: number; fenced?: boolean; enabled?: boolean } = {}) {
  const h = await harness(createRelayApp, { reserve: options.reserve ?? false })
  await h.placeRow()
  if (options.enabled !== true) {
    await h.database.query(`UPDATE relay_cells SET enabled = 0 WHERE cell_id = ?`, [RETIRING.id])
  }
  h.clock.now += options.silentMs ?? MINUTE
  if (options.fenced !== false) { await fence(h) }
  h.shadowState.feed = 'unverifiable'
  return h
}

// The cell and runtime tables the move's transactions lock, in order, each before or after the push.
function sourceLocks(h: Harness): string[] {
  const locked: string[] = []
  const transact = h.database.transaction.bind(h.database)
  vi.spyOn(h.database, 'transaction').mockImplementation(
    async (operation, options) =>
      await transact(async (transaction) => {
        const queryLocked = transaction.queryLocked.bind(transaction)
        transaction.queryLocked = async (sql, params, lockOptions) => {
          const table = /FROM (relay_cells|relay_cell_runtime) /.exec(sql)?.[1]
          if (table) { locked.push(`${table}:${h.pushes.length === 0 ? 'before' : 'after'}-push`) }
          return await queryLocked(sql, params, lockOptions)
        }
        try {
          return await operation(transaction)
        } finally {
          transaction.queryLocked = queryLocked
        }
      }, options)
  )
  return locked
}

async function expectMoved(h: Harness, response: Response) {
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({ v: 1, moved: true })
  expect((await h.row())?.cell_id).toBe(EDGE_CELL_ID)
  expect(h.pushes).toHaveLength(1)
}

describe('the dormant move off a source cell with no process', () => {
  it('moves a row off a fenced cell whose feed never answers, on either mode', async () => {
    for (const reserve of [false, true]) {
      for (const feed of ['unverifiable', 'pending'] as const) {
        const h = await deadSource({ reserve })
        h.shadowState.feed = feed
        await expectMoved(h, await h.move())
      }
    }
  })

  it('keeps database-mode counters as the truth', async () => {
    const h = await deadSource()
    await h.database.query(`UPDATE relay_assignments SET reserved_invites = 1`)
    await expectRefused(h, await h.move(), 'units_held')
  })

  it('answers feed_not_fresh, as ever, for a cell still enabled for placement', async () => {
    // An unverifiable poll and a stale heartbeat, fenced or not, however long silent.
    for (const options of [{}, { fenced: false }, { fenced: false, silentMs: TTL + MINUTE }]) {
      const h = await deadSource({ ...options, enabled: true })
      await expectBusy(h, await h.move(), 'feed_not_fresh')
      expect((await h.row())?.cell_id).toBe(RETIRING.id)
    }
  })

  it('takes no lock on a cell that reads enabled or still heartbeats', async () => {
    for (const options of [{ enabled: true }, { silentMs: 10_000 }]) {
      const h = await deadSource(options)
      const locked = sourceLocks(h)
      await expectBusy(h, await h.move(), 'feed_not_fresh')
      expect(locked).toEqual([])
    }
  })

  it('locks only the runtime row across the push, and the cell row after it', async () => {
    const h = await deadSource()
    const locked = sourceLocks(h)
    await expectMoved(h, await h.move())
    expect(locked).toEqual(['relay_cell_runtime:before-push', 'relay_cells:after-push'])
  })

  it('locks no cell row when a disabled cell is refused for want of a fence', async () => {
    const h = await deadSource({ fenced: false })
    const locked = sourceLocks(h)
    await expectRefused(h, await h.move(), 'source_not_fenced')
    expect(locked).toEqual(['relay_cell_runtime:before-push'])
  })

  it('refuses a disabled cell with no fence, or an expired one, however long silent', async () => {
    const unfenced = await deadSource({ fenced: false })
    await expectRefused(unfenced, await unfenced.move(), 'source_not_fenced')
    const expired = await deadSource()
    expired.clock.now += 6 * MINUTE
    await expectRefused(expired, await expired.move(), 'source_not_fenced')
    // Attested for another process than the runtime row's.
    const foreign = await deadSource({ fenced: false })
    await fence(foreign, 'an-older-process')
    await expectRefused(foreign, await foreign.move(), 'source_not_fenced')
    // Silence alone never moves a row: over a day without a heartbeat, fence lapsed or absent.
    for (const fenced of [true, false]) {
      const silent = await deadSource({ fenced })
      silent.clock.now += TTL + 60 * MINUTE
      await expectRefused(silent, await silent.move(), 'source_not_fenced')
      expect((await silent.row())?.cell_id).toBe(RETIRING.id)
    }
  })

  // A cell fenced before fence attempts existed: no attempt, no committed fence, only the
  // operator's adoption through the store, as the two admin routes write it.
  async function adopted() {
    const h = await deadSource({ fenced: false })
    await h.store.adoptLegacyCellFence(RETIRING.id, INCARNATION)
    await h.store.commitLegacyCellFenceAdoption(RETIRING.id, INCARNATION)
    return h
  }
  const tamper = async (h: Harness, table: string, column: string, value: string | number) =>
    await h.database.query(`UPDATE ${table} SET ${column} = ? WHERE cell_id = ?`, [value, RETIRING.id])

  it('moves a row off a cell whose legacy fence the operator adopted', async () => {
    const h = await adopted()
    expect(await h.database.query(`SELECT cell_id FROM relay_cell_committed_fences`)).toEqual([])
    await expectMoved(h, await h.move())
  })

  it('refuses an adoption that is uncommitted, expired or over an expired fence', async () => {
    const uncommitted = await deadSource({ fenced: false })
    await uncommitted.store.adoptLegacyCellFence(RETIRING.id, INCARNATION)
    await expectRefused(uncommitted, await uncommitted.move(), 'source_not_fenced')
    const lapsed = await adopted()
    lapsed.clock.now += 6 * MINUTE
    await expectRefused(lapsed, await lapsed.move(), 'source_not_fenced')
    // Each expiry is judged on its own.
    for (const table of ['relay_cell_legacy_fence_adoptions', 'relay_cell_fences']) {
      const h = await adopted()
      await tamper(h, table, 'expires_at', h.clock.now)
      await expectRefused(h, await h.move(), 'source_not_fenced')
      expect((await h.row())?.cell_id).toBe(RETIRING.id)
    }
  })

  it('refuses an adoption, or its fence, of another process or attested before the last heartbeat', async () => {
    for (const table of ['relay_cell_legacy_fence_adoptions', 'relay_cell_fences']) {
      const foreign = await adopted()
      await tamper(foreign, table, 'cell_incarnation', 'an-older-process')
      await expectRefused(foreign, await foreign.move(), 'source_not_fenced')
      const early = await adopted()
      const heartbeat = (await early.database.query(`SELECT last_heartbeat_at FROM relay_cell_runtime WHERE cell_id = ?`, [RETIRING.id]))[0]
      await tamper(early, table, 'attested_at', Number(heartbeat?.last_heartbeat_at) - 1)
      await expectRefused(early, await early.move(), 'source_not_fenced')
    }
  })

  it('judges an adopted cell as a committed one: enabled or heartbeating answers feed_not_fresh', async () => {
    const enabled = await adopted()
    await tamper(enabled, 'relay_cells', 'enabled', 1)
    await expectBusy(enabled, await enabled.move(), 'feed_not_fresh')
    // The returning process's heartbeat deletes the fence and its adoption.
    const back = await adopted()
    await back.store.recordCellHeartbeat({
      cellId: RETIRING.id, cellUrl: RETIRING.url, cellIncarnation: INCARNATION, startedAt: back.clock.now - MINUTE - 1_000, ready: true, observedRequests: 0
    })
    expect(await back.database.query(`SELECT cell_id FROM relay_cell_legacy_fence_adoptions`)).toEqual([])
    await expectBusy(back, await back.move(), 'feed_not_fresh')
  })

  it('answers feed_not_fresh while the process still heartbeats', async () => {
    const h = await deadSource({ silentMs: 10_000 })
    await expectBusy(h, await h.move(), 'feed_not_fresh')
  })

  it('answers source_returned when another process took the cell after the snapshot', async () => {
    const h = await deadSource()
    // Read 1 is the check before the transaction: the write queues ahead of the move's.
    h.shadowState.onSeatsRead = (reads) => {
      if (reads === 1) {
        void h.database.query(`UPDATE relay_cell_runtime SET cell_incarnation = 'a-new-process' WHERE cell_id = ?`, [RETIRING.id])
      }
    }
    await expectBusy(h, await h.move(), 'source_returned')
    expect((await h.row())?.cell_id).toBe(RETIRING.id)
  })

  it('answers source_returned when the map reads the source live again mid-move', async () => {
    for (const reads of [1, 2]) {
      const h = await deadSource()
      // Read 1 is before the transaction (judged under the row lock), read 2 under the lock
      // (judged after the push, which then rolls back).
      h.shadowState.onSeatsRead = (count) => {
        if (count === reads) { h.shadowState.feed = 'fresh' }
      }
      const response = await h.move()
      expect(response.status).toBe(503)
      expect(await response.json()).toEqual({ error: 'relay_edge_move_busy', reason: 'source_returned' })
      expect((await h.row())?.cell_id).toBe(RETIRING.id)
    }
  })

  it('still refuses a host seated, recently seated or booked on another cell', async () => {
    const seated = await deadSource()
    seated.shadowState.seated.add(HOST)
    await expectRefused(seated, await seated.move(), 'host_seated')
    const left = await deadSource()
    left.shadowState.recentlyLeftAt.set(HOST, Date.now() - MINUTE)
    await expectRefused(left, await left.move(), 'host_recently_seated')
    const booked = await deadSource()
    booked.shadowState.booking = { cellId: OTHER.id, epoch: 9, at: Date.now() - MINUTE }
    await expectRefused(booked, await booked.move(), 'host_booked')
  })

  it('still answers feed_not_fresh for a live source with a stale or foreign feed, however fenced', async () => {
    for (const feed of ['stale', 'mismatch', 'partial'] as const) {
      const h = await deadSource()
      h.shadowState.feed = feed
      await expectBusy(h, await h.move(), 'feed_not_fresh')
    }
  })

  it('still answers feed_not_fresh for a source with no runtime row', async () => {
    const h = await deadSource()
    await h.database.query(`DELETE FROM relay_cell_runtime WHERE cell_id = ?`, [RETIRING.id])
    await expectBusy(h, await h.move(), 'feed_not_fresh')
  })
})
