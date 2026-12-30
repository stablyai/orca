import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { CellReserveClient } from '../../cell/reservations/cell-reserve-client.js'
import type { ReserveRequest } from '../../cell/reservations/cell-reserve-contract.js'
import type { SeatFeedResponse } from '../../cell/seats/seat-feed-schema.js'
import { ShadowSeatDirectory } from '../../cell/seats/shadow-seat-directory.js'
import type { SeatFeedCell } from '../../cell/seats/shadow-seat-poller.js'
import type { RelayDatabase } from '../../database/database.js'
import { openRelayDatabase } from '../../database/open-relay-database.js'
import { RelayAssignmentStore } from '../assignment-store.js'
import { ReserveAssignment } from './reserve-assignment.js'
import { ReserveLedgerWriter } from './reserve-ledger-writer.js'
import { ReservePlacer } from './reserve-placement.js'

const databaseUrl = process.env.ORCA_RELAY_TEST_POSTGRES_URL
const describePostgres = databaseUrl ? describe : describe.skip

const CELL: SeatFeedCell = {
  cellId: 'epoch-cell',
  cellUrl: 'https://epoch-cell.example.test',
  region: 'us-central1',
  heartbeatExpiresAt: 2_000_000_000_000,
  requiredForComplete: true,
  general: true
}
const WRONG_CELL = 4409
type ReadRow = ConstructorParameters<typeof ReserveAssignment>[0]['readRow']
const userId = `epoch-${randomUUID()}`

// A newer seat must have a higher epoch, or the cell keeps the older one.
describePostgres('reserve placement epochs against PostgreSQL rows', () => {
  let database: RelayDatabase

  beforeAll(async () => {
    database = await openRelayDatabase({ databaseUrl, dataDir: '' })
  })

  afterAll(async () => {
    try {
      await database.query('DELETE FROM relay_assignments WHERE user_id = ?', [userId])
    } finally {
      await database.close()
    }
  })

  // A director that just started: its map holds only what the cell's first answer says.
  function startDirector(
    options: { rows?: RelayDatabase; feed?: Partial<SeatFeedResponse>; readRow?: ReadRow } = {}
  ) {
    let now = 1_000_000
    const booked: number[] = []
    const directory = new ShadowSeatDirectory()
    directory.setCells([CELL.cellId])
    directory.apply(
      CELL.cellId,
      {
        v: 1,
        cellId: CELL.cellId,
        incarnation: 'incarnation-1',
        seq: 0,
        at: now,
        admitModeEffective: 'reserve',
        counts: { units: 0, bookings: 0, ceiling: 100 },
        intake: { perSec: 20, burst: 20, tokens: 20 },
        full: [],
        ...options.feed
      },
      now
    )
    const placer = new ReservePlacer(
      () => now,
      () => 0
    )
    const store = new RelayAssignmentStore(options.rows ?? database, () => now)
    const placement = new ReserveAssignment({
      mode: 'on',
      directory,
      cells: () => [CELL],
      startedAt: now,
      placer,
      client: new CellReserveClient({
        directorId: 'epoch-director',
        identityToken: async () => 'token',
        flushMs: 0,
        fetch: async (_url, init) => {
          const request: ReserveRequest = JSON.parse(String(init?.body))
          booked.push(...request.items.map((item) => item.epoch))
          return Response.json({ v: 1, results: request.items.map(() => ({ outcome: 'ok' })) })
        }
      }),
      readRow: options.readRow ?? (async (identity) => await store.hostWhereabouts(identity)),
      now: () => now,
      random: () => 0,
      log: () => undefined
    })
    // A new director has no intake budget until a moment has passed.
    for (const cell of placement.placementCells()) {
      placer.hasBudget(cell)
    }
    now += 1_000
    return { placement, booked }
  }

  async function writeRow(relayHostId: string, epoch: number): Promise<void> {
    const writer = new ReserveLedgerWriter(database, { log: () => undefined })
    writer.enqueue({ userId, relayHostId, cellId: CELL.cellId, epoch })
    await writer.flush()
    // flush() keeps a failed write instead of throwing.
    expect(writer.pending()).toBe(0)
  }

  const fresh = { reconnect: false, region: 'us-central1' } as const

  it('books above the row after every director restart, and a late write cannot lower the row', async () => {
    const identity = { userId, relayHostId: 'epochhostrestart' }
    await writeRow(identity.relayHostId, 41)

    const first = startDirector()
    expect(await first.placement.plan(identity, fresh)).toMatchObject({
      kind: 'answer',
      lane: 'placement',
      assignment: { cellId: 'epoch-cell', assignmentEpoch: 42 }
    })
    await writeRow(identity.relayHostId, 42)
    await writeRow(identity.relayHostId, 7)

    const second = startDirector()
    expect(await second.placement.plan(identity, fresh)).toMatchObject({
      assignment: { assignmentEpoch: 43 }
    })
    expect([...first.booked, ...second.booked]).toEqual([42, 43])
  })

  it('books higher again when the host asks before feed or row show the first booking', async () => {
    const identity = { userId, relayHostId: 'epochhostasktwic' }
    await writeRow(identity.relayHostId, 41)
    const director = startDirector()

    await director.placement.plan(identity, fresh)
    await director.placement.plan(identity, fresh)
    expect(director.booked).toEqual([42, 43])
  })

  it.each([
    { higher: 'row', relayHostId: 'epochhostturned1', rowEpoch: 90, leftEpoch: 12, booked: 91 },
    { higher: 'map', relayHostId: 'epochhostturned2', rowEpoch: 90, leftEpoch: 95, booked: 96 }
  ])('books above row and map when a host was turned away and the $higher is higher', async (c) => {
    const identity = { userId, relayHostId: c.relayHostId }
    await writeRow(c.relayHostId, c.rowEpoch)
    // Read beforehand: after a turn-away the director gives the read one second of real time.
    const row = await new RelayAssignmentStore(database).hostWhereabouts(identity)
    const director = startDirector({
      readRow: async () => row,
      feed: {
        recentlyLeft: [{ ...identity, epoch: c.leftEpoch, closeCode: WRONG_CELL, at: 999_000 }]
      }
    })

    expect(await director.placement.plan(identity, fresh)).toMatchObject({
      assignment: { assignmentEpoch: c.booked }
    })
    expect(director.booked).toEqual([c.booked])
  })

  it('books nothing for an unknown host while its row cannot be read', async () => {
    const closed = await openRelayDatabase({ databaseUrl, dataDir: '' })
    await closed.close()
    const director = startDirector({ rows: closed })

    expect(
      await director.placement.plan({ userId, relayHostId: 'epochhostunknown' }, fresh)
    ).toEqual({ kind: 'retry', retryAfterSeconds: 2, reason: 'database' })
    expect(director.booked).toEqual([])
  })
})
