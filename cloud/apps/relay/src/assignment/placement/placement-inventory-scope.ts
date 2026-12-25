import { RELAY_DEFAULT_REGION, type RelayRegion } from '@orca-cloud/relay-contract/relay-regions'
import { type CellInventoryLockMode, lockCellRows } from '../assignment-locks.js'
import { text } from '../assignment-rows.js'
import { cellRegion } from './cell-liveness.js'
import type { RelayDatabase, SqlRow } from '../../database/database.js'

// 'isolated' and 'isolated-other-regions': the general rows a roll-isolated
// incumbent can move to, its own region first, never its own row. The source
// row is the one a drain's releases keep busy.
export type AssignmentInventoryScope =
  | 'none'
  | 'general'
  | 'isolated'
  | 'isolated-other-regions'
  | 'all'

export type IsolatedReplacementTier = 'same-region' | 'other-regions'

export type RetriedAssignmentInventoryScope = Exclude<AssignmentInventoryScope, 'none'>

export class AssignmentInventoryLockUnavailable extends Error {
  constructor(readonly inventoryScope: RetriedAssignmentInventoryScope) {
    super('database_lock_unavailable')
  }
}

// Postgres holds row locks to COMMIT, so the next tier needs a new transaction.
export class AssignmentIsolatedTierExhausted extends Error {
  constructor(readonly source: { cellId: string; region: RelayRegion }) {
    super('assignment_isolated_tier_exhausted')
  }
}

export class AssignmentInventoryScopeChanged extends Error {
  constructor() {
    super('assignment_inventory_scope_changed')
  }
}

// The placement region has no database cell with room; nothing was written.
export class AssignmentRegionFull extends Error {
  // Set when the host is leaving a roll-isolated cell in that region.
  constructor(readonly isolatedSource?: { cellId: string; region: RelayRegion }) {
    super('assignment_region_full')
  }
}

// No database cell anywhere had room; nothing was written. Same message, so callers and
// the public answer are unchanged.
export class AssignmentCapacityExhausted extends Error {
  // The host row's epoch read in that attempt (0 for none): a reserve spill mints above it.
  constructor(readonly rowEpoch: number) {
    super('relay_capacity_exhausted')
  }
}

// The rows a roll-isolated incumbent may move to in one tier: general cells
// in its own region, or in every other region, never its own. Placement
// re-reads admission and headroom under the lock.
export async function lockIsolatedReplacementCells(
  database: RelayDatabase,
  sourceCellId: string | undefined,
  tier: IsolatedReplacementTier,
  mode: CellInventoryLockMode
): Promise<SqlRow[]> {
  if (sourceCellId === undefined) {
    throw new AssignmentInventoryScopeChanged()
  }
  const sourceRegion = await cellRegion(database, sourceCellId)
  const candidates = await database.query(
    `SELECT admission.cell_id FROM relay_cell_admission admission
       LEFT JOIN relay_cell_regions region ON region.cell_id = admission.cell_id
       WHERE admission.admission_state = 'general' AND admission.cell_id <> ?
         AND COALESCE(region.region, ?) ${tier === 'same-region' ? '=' : '<>'} ?`,
    [sourceCellId, RELAY_DEFAULT_REGION, sourceRegion]
  )
  if (candidates.length === 0) {
    if (tier === 'same-region') {
      throw new AssignmentIsolatedTierExhausted({ cellId: sourceCellId, region: sourceRegion })
    }
    throw new AssignmentInventoryScopeChanged()
  }
  return await lockCellRows(
    database,
    candidates.map((row) => text(row, 'cell_id')),
    mode,
    'isolated-replacement'
  )
}
