import type { AssignmentIdentity } from './assignment-types.js'
import type { CellLockHoldSite } from '../database/cell-inventory-hold-samples.js'
import type { RelayDatabase, RelayLockOptions, SqlRow } from '../database/database.js'

// Lock order across all roles: relay_assignments → relay_assignment_migrations/activity_leases →
// relay_control_connection_reservations → relay_cells (including conditional reservation UPDATE).
// Per-host locks precede the cell shared by all hosts to prevent cross-host deadlocks and shorten
// cell hold time across distant-Postgres round trips. Inventory-first paths acquire tiers 1–3
// before inventory and recheck afterward. The idle rehome commit takes its control and worker rows
// first, then this order, ending on one target cell.

// Global FOR UPDATE queues exhaust pooled clients; tune this wait using cellInventoryHoldMsMax.
const CELL_INVENTORY_LOCK_TIMEOUT_MS = 500

// The same inventory lock is taken by live requests and by background sweeps,
// and the right failure mode differs per caller.
export type CellInventoryLockMode =
  // Bound the wait so a blocked request stops occupying a pooled client.
  | 'request'
  // Never queue: the caller handles database_lock_unavailable and moves on.
  | 'nowait'
  // Keep pool default for sweeps; an early 55P03 becomes terminal retry exhaustion and spends the incident gate’s 300/5min budget.
  | 'pool-default'

export const ASSIGNMENT_LOCK_RETRY_DEADLINE_MS = 15_000
const ASSIGNMENT_LOCK_RETRY_MAX_DELAY_MS = 50

// Own release often holds this host row while queued on the cell; refuse rather than monopolize sticky admission until that queue drains.
export class RelayAssignmentRowBusyError extends Error {
  constructor() {
    super('relay_assignment_row_busy')
  }
}

export async function assignmentRow(
  database: RelayDatabase,
  identity: AssignmentIdentity,
  failIfUnavailable = false
): Promise<SqlRow | undefined> {
  return (
    await database.queryLocked(
      `SELECT * FROM relay_assignments WHERE user_id = ? AND relay_host_id = ?`,
      [identity.userId, identity.relayHostId],
      { failIfUnavailable }
    )
  )[0]
}

// NOWAIT unless the caller grants a bounded wait; either way a held row
// surfaces as RelayAssignmentRowBusyError, never as a retried lock timeout.
export async function assignmentRowOrBusy(
  database: RelayDatabase,
  identity: AssignmentIdentity,
  waitMs?: number
): Promise<SqlRow | undefined> {
  try {
    return (
      await database.queryLocked(
        `SELECT * FROM relay_assignments WHERE user_id = ? AND relay_host_id = ?`,
        [identity.userId, identity.relayHostId],
        waitMs === undefined ? { failIfUnavailable: true } : { lockTimeoutMs: waitMs }
      )
    )[0]
  } catch (error) {
    if (
      isDatabaseLockUnavailable(error) ||
      (waitMs !== undefined && isDatabaseLockTimeout(error))
    ) {
      throw new RelayAssignmentRowBusyError()
    }
    throw error
  }
}

export async function lockAssignmentActivities(
  database: RelayDatabase,
  identity: AssignmentIdentity,
  failIfUnavailable = false
): Promise<SqlRow[]> {
  // Lease rows always precede the globally ordered capacity rows.
  return await database.queryLocked(
    `SELECT * FROM relay_assignment_activity_leases
       WHERE user_id = ? AND relay_host_id = ? ORDER BY activity_id ASC`,
    [identity.userId, identity.relayHostId],
    { failIfUnavailable }
  )
}

// Lock this host’s reservations before any cell row (tier 3); the set is known before placement selection.
export async function lockControlConnectionReservations(
  database: RelayDatabase,
  identity: AssignmentIdentity,
  mode: CellInventoryLockMode = 'request'
): Promise<void> {
  const { measureHoldMs: _sampled, ...wait } = cellInventoryLockOptions(mode)
  await database.queryLocked(
    `SELECT reservation_id FROM relay_control_connection_reservations
       WHERE user_id = ? AND relay_host_id = ? ORDER BY reservation_id ASC`,
    [identity.userId, identity.relayHostId],
    wait
  )
}

export async function lockCellInventory(
  database: RelayDatabase,
  mode: CellInventoryLockMode
): Promise<SqlRow[]> {
  // Every capacity-changing assignment takes the tiny cell inventory in one
  // order; dynamically locking only the selected target allowed cross-cell cycles.
  const rows = await database.queryLocked(
    `SELECT * FROM relay_cells ORDER BY cell_id ASC`,
    [],
    cellInventoryLockOptions(mode)
  )
  return rows
}

export async function lockGeneralCellInventory(
  database: RelayDatabase,
  mode: CellInventoryLockMode
): Promise<SqlRow[]> {
  const rows = await database.queryLocked(
    `SELECT * FROM relay_cells
       WHERE cell_id IN (
         SELECT cell_id FROM relay_cell_admission WHERE admission_state = 'general'
       )
       ORDER BY cell_id ASC`,
    [],
    cellInventoryLockOptions(mode)
  )
  return rows
}

// Lock touched cells in inventory’s ascending order to avoid cycles. Honor caller wait policy so sweeps tolerate contention; sample only named sites so short holds cannot flatter inventory metrics.
export async function lockCellRows(
  database: RelayDatabase,
  cellIds: string[],
  mode: CellInventoryLockMode = 'request',
  holdSite?: CellLockHoldSite
): Promise<SqlRow[]> {
  const distinct = [...new Set(cellIds)]
  const { measureHoldMs: _sampled, ...wait } = cellInventoryLockOptions(mode)
  return await database.queryLocked(
    `SELECT * FROM relay_cells WHERE cell_id IN (${distinct.map(() => '?').join(', ')})
       ORDER BY cell_id ASC`,
    distinct,
    holdSite ? { ...wait, measureHoldMs: true, holdSite } : wait
  )
}

function cellInventoryLockOptions(mode: CellInventoryLockMode): RelayLockOptions {
  if (mode === 'nowait') {
    return { failIfUnavailable: true, measureHoldMs: true }
  }
  if (mode === 'pool-default') {
    return { measureHoldMs: true }
  }
  return { lockTimeoutMs: CELL_INVENTORY_LOCK_TIMEOUT_MS, measureHoldMs: true }
}

export async function withAssignmentLockRetry<T>(
  operation: (inventoryFirst: boolean) => Promise<T>
): Promise<T> {
  const deadline = Date.now() + ASSIGNMENT_LOCK_RETRY_DEADLINE_MS
  let inventoryFirst = false
  while (true) {
    try {
      return await operation(inventoryFirst)
    } catch (error) {
      if (!isDatabaseLockUnavailable(error) || Date.now() >= deadline) {
        throw error
      }
      inventoryFirst = true
    }
    // The retry joins the cell queue without holding later legacy-cycle locks.
    await waitForAssignmentLockRetry(deadline)
  }
}

export async function waitForAssignmentLockRetry(deadline: number): Promise<void> {
  const remainingMs = Math.max(0, deadline - Date.now())
  const maxDelayMs = Math.min(ASSIGNMENT_LOCK_RETRY_MAX_DELAY_MS, remainingMs)
  const delayMs = Math.floor(Math.random() * (maxDelayMs + 1))
  await new Promise((resolve) => setTimeout(resolve, delayMs))
}

export function isDatabaseLockUnavailable(error: unknown): boolean {
  return error instanceof Error && error.message === 'database_lock_unavailable'
}

export function isDatabaseLockTimeout(error: unknown): boolean {
  return String((error as { code?: unknown }).code) === '55P03'
}

// NOWAIT skips re-derive from durable state next tick; log one contention summary, never sweep failure or quarantine.
export function warnSweepCellInventoryBusy(sweep: string, skipped: number): void {
  if (skipped === 0) {
    return
  }
  console.warn(JSON.stringify({ event: 'orca_relay_sweep_cell_inventory_busy', sweep, skipped }))
}
