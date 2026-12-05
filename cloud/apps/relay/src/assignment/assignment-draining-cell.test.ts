import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RelayCellConfig } from '../config.js'
import { RelayAssignmentStore } from './assignment-store.js'
import { openInMemoryRelayDatabase, type RelayDatabase } from '../database.js'

const CELLS: RelayCellConfig[] = [
  { id: 'cell-a', url: 'https://relay-a.example.com', capacityRequests: 10 },
  { id: 'cell-b', url: 'https://relay-b.example.com', capacityRequests: 10 },
  { id: 'cell-c', url: 'https://relay-c.example.com', capacityRequests: 10 }
]
const IDENTITY = { userId: 'user-a', relayHostId: 'host000000000001' }

// STA-19512: an admin-drained cell keeps heartbeating ready and refuses every host hello with
// 4503, so a sticky re-grant (or a least-loaded pick of the now-empty cell) loops the desktop.
describe('RelayAssignmentStore and draining cells', () => {
  let database: RelayDatabase | undefined

  afterEach(async () => await database?.close())

  async function setup(
    draining: Set<string>,
    now: () => number = () => 100
  ): Promise<RelayAssignmentStore> {
    database = await openInMemoryRelayDatabase()
    const store = new RelayAssignmentStore(database, now, {
      cellDraining: (cellId) => draining.has(cellId)
    })
    await store.reconcileCells(CELLS)
    return store
  }

  async function assignment(): Promise<Record<string, unknown>> {
    return (
      await database!.query(
        `SELECT * FROM relay_assignments WHERE user_id = ? AND relay_host_id = ?`,
        [IDENTITY.userId, IDENTITY.relayHostId]
      )
    )[0]!
  }

  async function reserved(cellId: string): Promise<number> {
    const row = (
      await database!.query(`SELECT reserved_requests FROM relay_cells WHERE cell_id = ?`, [cellId])
    )[0]!
    return Number(row['reserved_requests'])
  }

  it('re-places a host pinned to a draining migration-only cell', async () => {
    const draining = new Set<string>()
    const store = await setup(draining)
    const first = await store.assign(IDENTITY)
    // The stranded rule deliberately leaves migration-only pins alone; drain evidence does not.
    await store.setCellAdmissionState(first.cellId, 'migration-only')
    expect((await store.assign(IDENTITY)).cellId).toBe(first.cellId)

    draining.add(first.cellId)
    const moved = await store.assign(IDENTITY)
    expect(moved.cellId).not.toBe(first.cellId)
    expect(moved.assignmentEpoch).toBe(first.assignmentEpoch + 1)
  })

  it('re-places a host pinned to a draining general cell and never back onto it', async () => {
    const draining = new Set<string>()
    const store = await setup(draining)
    const first = await store.assign(IDENTITY)
    draining.add(first.cellId)
    const moved = await store.assign(IDENTITY)
    expect(moved.cellId).not.toBe(first.cellId)
  })

  it('keeps a fresh placement off a draining cell even when it is the least loaded', async () => {
    const store = await setup(new Set(['cell-a']))
    for (let host = 1; host <= 3; host += 1) {
      const placed = await store.assign({
        userId: 'user-a',
        relayHostId: `host00000000000${host}`
      })
      expect(placed.cellId).not.toBe('cell-a')
    }
  })

  it('keeps the pin when no drain is reported', async () => {
    const store = await setup(new Set())
    const first = await store.assign(IDENTITY)
    await store.setCellAdmissionState(first.cellId, 'migration-only')
    const again = await store.assign(IDENTITY)
    expect(again).toMatchObject({ cellId: first.cellId, assignmentEpoch: first.assignmentEpoch })
  })

  it('keeps a host whose migration targets the draining cell, in sticky, assign and resolve', async () => {
    // Moving it would leave the migration open at its epoch against a row at a third one.
    const draining = new Set<string>()
    const store = await setup(draining)
    const first = await store.assign(IDENTITY)
    await store.setCellEnabled(first.cellId, false)
    const target = first.cellId === 'cell-b' ? 'cell-c' : 'cell-b'
    const migration = await store.startEvacuation(IDENTITY, target)
    const migrated = await assignment()
    expect(migrated['cell_id']).toBe(target)
    draining.add(target)

    const kept = await store.assign(IDENTITY)
    expect(kept).toMatchObject({ cellId: target, assignmentEpoch: migration.assignmentEpoch })
    const resolved = await store.resolve(IDENTITY, { classifyHomeRollIsolation: true })
    expect(resolved?.homeCellDraining).toBeUndefined()
    const open = await database!.query(
      `SELECT * FROM relay_assignment_migrations WHERE completed_at IS NULL AND aborted_at IS NULL`
    )
    expect(open).toHaveLength(1)
  })

  it('classifies a draining home for the drain-return lane only without a migration', async () => {
    const draining = new Set<string>()
    const store = await setup(draining)
    const first = await store.assign(IDENTITY)
    const verify = () => store.resolve(IDENTITY, { classifyHomeRollIsolation: true })
    expect((await verify())?.homeCellDraining).toBeUndefined()
    draining.add(first.cellId)
    expect(await verify()).toMatchObject({ cellId: first.cellId, homeCellDraining: true })
    // Unclassified reads (the region-correction report) are unchanged.
    expect((await store.resolve(IDENTITY))?.homeCellDraining).toBeUndefined()
    await database!.query(
      `UPDATE relay_assignments SET migration_leases = 1 WHERE user_id = ? AND relay_host_id = ?`,
      [IDENTITY.userId, IDENTITY.relayHostId]
    )
    expect((await verify())?.homeCellDraining).toBeUndefined()
  })

  it('lets a current roll stamp win over draining: region-bound replacement and its metric', async () => {
    const draining = new Set<string>()
    const store = await setup(draining)
    const first = await store.assign(IDENTITY)
    await database!.query(
      `UPDATE relay_cell_admission SET admission_state = 'migration-only', roll_isolated_at = ?
       WHERE cell_id = ?`,
      [100, first.cellId]
    )
    draining.add(first.cellId)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      expect((await store.resolve(IDENTITY, { classifyHomeRollIsolation: true }))).toMatchObject({
        homeCellRollIsolated: true
      })
      expect(
        (await store.resolve(IDENTITY, { classifyHomeRollIsolation: true }))?.homeCellDraining
      ).toBeUndefined()
      const moved = await store.assign(IDENTITY)
      expect(moved.cellId).not.toBe(first.cellId)
      const events = warn.mock.calls.map((call) => String(call[0]))
      expect(events.some((line) => line.includes('orca_relay_sticky_replaced_off_isolated_cell'))).toBe(true)
      expect(events.some((line) => line.includes('orca_relay_sticky_replaced_off_draining_cell'))).toBe(false)
    } finally {
      warn.mockRestore()
    }
  })

  it('keeps live control and splice leases, and their units, on the draining cell', async () => {
    const draining = new Set<string>()
    const store = await setup(draining)
    const first = await store.assign(IDENTITY)
    for (const [activityId, kind] of [
      ['control:live-1', 'control'],
      ['splice:live-1', 'splice']
    ]) {
      await database!.query(
        `INSERT INTO relay_assignment_activity_leases
         (user_id, relay_host_id, activity_id, activity_kind, cell_id,
          request_units, expires_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
        [IDENTITY.userId, IDENTITY.relayHostId, activityId, kind, first.cellId, 600_000, 100]
      )
    }
    const leaseUnits = Number(
      (
        await database!.query(
          `SELECT SUM(request_units) AS units FROM relay_assignment_activity_leases WHERE cell_id = ?`,
          [first.cellId]
        )
      )[0]!['units']
    )
    // Charge the inserted leases to their cell, as the paths that write them do.
    await database!.query(`UPDATE relay_cells SET reserved_requests = ? WHERE cell_id = ?`, [
      leaseUnits,
      first.cellId
    ])
    draining.add(first.cellId)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    let moved
    try {
      moved = await store.assign(IDENTITY)
      expect(warn.mock.calls.some((call) => String(call[0]).includes('orca_relay_sticky_replaced_off_draining_cell'))).toBe(true)
    } finally {
      warn.mockRestore()
    }
    expect(moved.cellId).not.toBe(first.cellId)
    // Leases are kept (they drain with the cell's sessions) and still charge the draining cell.
    const leases = await database!.query(
      `SELECT activity_id, cell_id FROM relay_assignment_activity_leases WHERE cell_id = ?`,
      [first.cellId]
    )
    expect(leases.map((row) => row['activity_id'])).toEqual(
      expect.arrayContaining(['control:live-1', 'splice:live-1'])
    )
    expect(await reserved(first.cellId)).toBe(leaseUnits)
    expect(await reserved(moved.cellId)).toBe(1)
    const row = await assignment()
    expect(row['reserved_splices']).toBe(1)
    expect(Number(row['reserved_controls'])).toBeGreaterThanOrEqual(2)
  })

  it('re-places a draining reserve-mode pin above the epoch floor', async () => {
    const draining = new Set<string>()
    const store = await setup(draining)
    const first = await store.assign(IDENTITY)
    await database!.query(
      `INSERT INTO relay_cell_admit_modes (cell_id, admit_mode, updated_at) VALUES (?, 'reserve', 100)`,
      [first.cellId]
    )
    draining.add(first.cellId)
    const moved = await store.assign(IDENTITY, undefined, undefined, undefined, { epochFloor: 10 })
    expect(moved.cellId).not.toBe(first.cellId)
    expect(moved.assignmentEpoch).toBe(11)
  })
})

