import { afterEach, describe, expect, it } from 'vitest'
import type { RelayCellConfig } from '../config.js'
import { RelayAssignmentStore } from './assignment-store.js'
import { openInMemoryRelayDatabase, type RelayDatabase } from '../database.js'

const CELLS: RelayCellConfig[] = [
  { id: 'cell-a', url: 'https://relay-a.example.com', capacityRequests: 10 },
  { id: 'cell-b', url: 'https://relay-b.example.com', capacityRequests: 10 }
]
const IDENTITY = { userId: 'user-a', relayHostId: 'host000000000001' }

// STA-19512: an admin-drained cell keeps heartbeating ready and refuses every host hello with
// 4503, so a sticky re-grant (or a least-loaded pick of the now-empty cell) loops the desktop.
describe('RelayAssignmentStore and draining cells', () => {
  let database: RelayDatabase | undefined

  afterEach(async () => await database?.close())

  async function setup(draining: Set<string>): Promise<RelayAssignmentStore> {
    database = await openInMemoryRelayDatabase()
    const store = new RelayAssignmentStore(database, () => 100, {
      cellDraining: (cellId) => draining.has(cellId)
    })
    await store.reconcileCells(CELLS)
    return store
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
      expect(placed.cellId).toBe('cell-b')
    }
  })

  it('keeps the pin when no drain is reported', async () => {
    const store = await setup(new Set())
    const first = await store.assign(IDENTITY)
    await store.setCellAdmissionState(first.cellId, 'migration-only')
    const again = await store.assign(IDENTITY)
    expect(again).toMatchObject({ cellId: first.cellId, assignmentEpoch: first.assignmentEpoch })
  })
})
