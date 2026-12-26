import { integer, optionalInteger, text } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import type { AssignmentIdentity } from '../assignment-types.js'
import { cellIsLive } from './cell-liveness.js'
import {
  type CellAdmissionState,
  isCellAdmissionState
} from '../../cell/admission/cell-admission-selector.js'
import type { RelayDatabase, SqlRow } from '../../database/database.js'

// Stranded grants must be old enough to attach (90s lease), yet recent enough to prove a retry loop; ordinary dormancy uses 24h (#225).
const STRANDED_MIN_GRANT_AGE_MS = 60_000
const STRANDED_RECENT_ACTIVITY_MS = 15 * 60_000

// Same-cap isolate writes migration-only and restore writes general; existing-only still serves incumbents and cannot signal a roll.
export const ROLL_ISOLATED_ADMISSION: CellAdmissionState = 'migration-only'

// A stamp older than a ~15-minute roll may be a failed wave or old-restore orphan; keep the possibly healthy pin for operator recovery.
const ROLL_ISOLATION_STAMP_MAX_AGE_MS = 2 * 60 * 60_000

type PinnedCellAdmission = {
  state: CellAdmissionState
  // Set only by the same-cap roll's isolate step; cleared by any write that
  // moves the cell out of 'migration-only'.
  rollIsolatedAt: number | undefined
}

// One predicate for "isolated for a roll in progress", shared by re-placement and
// the reconnect classification so the drain-return lane admits the hosts the
// re-placement rule would move.
export function rollIsolationIsCurrent(
  admission: PinnedCellAdmission | undefined,
  now: number
): boolean {
  return (
    admission?.state === ROLL_ISOLATED_ADMISSION &&
    admission.rollIsolatedAt !== undefined &&
    now - admission.rollIsolatedAt < ROLL_ISOLATION_STAMP_MAX_AGE_MS
  )
}

// Unlocked on purpose: this only names the row to lock next, and the caller
// re-checks the pin once the assignment row is held.
export async function readPinnedCellId(
  database: RelayDatabase,
  identity: AssignmentIdentity
): Promise<string | undefined> {
  const row = (
    await database.query(
      `SELECT cell_id FROM relay_assignments WHERE user_id = ? AND relay_host_id = ?`,
      [identity.userId, identity.relayHostId]
    )
  )[0]
  return row ? text(row, 'cell_id') : undefined
}

// One read for both the class and the roll stamp, so the sticky hot path pays
// a single indexed row lookup rather than one per question.
export async function pinnedCellAdmission(
  database: RelayDatabase,
  cellId: string
): Promise<PinnedCellAdmission | undefined> {
  const row = (
    await database.query(
      `SELECT admission_state, roll_isolated_at FROM relay_cell_admission WHERE cell_id = ?`,
      [cellId]
    )
  )[0]
  // Unknown admission must retain the pin; never throw from the per-dial sticky reader that authorizes moves.
  if (!row || !isCellAdmissionState(row['admission_state'])) {
    return undefined
  }
  return {
    state: row['admission_state'],
    rollIsolatedAt: optionalInteger(row, 'roll_isolated_at')
  }
}

// Existing-only pins (#194) assume attaches still work; C3 decommission broke this (#225). Prove stranding from a recent grant old enough to attach but with no live activity: reservation rows may not exist and expired leases are pruned.
export async function assignmentStrandedOnUnservedCell(
  context: AssignmentStoreContext,
  transaction: RelayDatabase,
  identity: AssignmentIdentity,
  existing: SqlRow,
  now: number,
  // Read by the caller when it needs the same row for another question.
  admissionState?: CellAdmissionState
): Promise<boolean> {
  const lastActivityAt = integer(existing, 'last_activity_at')
  if (
    now < lastActivityAt + STRANDED_MIN_GRANT_AGE_MS ||
    now >= lastActivityAt + STRANDED_RECENT_ACTIVITY_MS
  ) {
    return false
  }
  const state =
    admissionState ?? (await pinnedCellAdmission(transaction, text(existing, 'cell_id')))?.state
  // Unknown or missing admission fails safe: the pin stays.
  if (state !== 'existing-only') {
    return false
  }
  // A reserve cell keeps no activity rows and its ledger stamps last_activity_at, so zero
  // leases proves nothing; a dead one is left to the dead-reserve path and its fence.
  if (await context.reserveModes.mayBeReserveCell(text(existing, 'cell_id'), transaction)) {
    return false
  }
  const liveLeases = (
    await transaction.query(
      `SELECT COUNT(*) AS live FROM relay_assignment_activity_leases
         WHERE user_id = ? AND relay_host_id = ? AND expires_at > ?
           AND activity_id NOT LIKE 'control-pending:%'`,
      [identity.userId, identity.relayHostId, now]
    )
  )[0]
  return integer(liveLeases!, 'live') === 0
}

// Roll-isolated cells heartbeat ready but reject attaches with 4503, so cellIsLive misses retry loops. Require a roll stamp: migration-only also durably holds evacuation/Asia rollback/failed-wave/new-cell hosts that must stay pinned.
export async function incumbentCellIsolatedForRoll(
  database: RelayDatabase,
  identity: AssignmentIdentity,
  existing: SqlRow,
  // Use caller’s instant consistently; stamp age decides host movement.
  now: number,
  // Placement has already read the whole table; sticky has not, and a single
  // pinned cell does not justify a second fleet-wide read.
  admission?: ReadonlyMap<string, CellAdmissionState>,
  // Sticky has already read the pinned row for the stranded rule.
  pinnedAdmission?: PinnedCellAdmission
): Promise<boolean> {
  const cellId = text(existing, 'cell_id')
  // Placement's map answers the common "not parked at all" case for free; the
  // stamp itself is only on the row, so a migration-only incumbent still pays
  // the single-row read.
  if (admission && admission.get(cellId) !== ROLL_ISOLATED_ADMISSION) {
    return false
  }
  const pinned = pinnedAdmission ?? (await pinnedCellAdmission(database, cellId))
  if (!rollIsolationIsCurrent(pinned, now)) {
    return false
  }
  if (integer(existing, 'migration_leases') > 0) {
    return false
  }
  // Durable migration owns both epochs beyond the 15-minute counter lease; counter-only checks could move a stalled migration’s host.
  const open = (
    await database.query(
      `SELECT COUNT(*) AS open FROM relay_assignment_migrations
         WHERE user_id = ? AND relay_host_id = ?
           AND completed_at IS NULL AND aborted_at IS NULL`,
      [identity.userId, identity.relayHostId]
    )
  )[0]
  return integer(open!, 'open') === 0
}

// Why: one relay container per VM, and a MIG that deletes before it creates, so a process
// started after the stamp is not the drained one. Fresh and (capped) empty: it holds nothing.
export async function isolatedCellRestartedSinceRoll(
  context: AssignmentStoreContext,
  database: RelayDatabase,
  cellId: string,
  now: number
): Promise<boolean> {
  const row = (
    await database.query(
      `SELECT runtime.started_at, runtime.last_heartbeat_at, admission.roll_isolated_at,
           CASE WHEN EXISTS (
             SELECT 1 FROM relay_cell_connection_limits limits WHERE limits.cell_id = runtime.cell_id
           ) THEN 1 ELSE 0 END AS capped,
           CASE WHEN connections.cell_incarnation = runtime.cell_incarnation
             AND connections.total_connections = 0 AND connections.in_flight_connections = 0
           THEN 1 ELSE 0 END AS holds_nothing
         FROM relay_cell_runtime runtime
         JOIN relay_cell_admission admission ON admission.cell_id = runtime.cell_id
         LEFT JOIN relay_cell_connection_runtime connections
           ON connections.cell_id = runtime.cell_id
         WHERE runtime.cell_id = ?`,
      [cellId]
    )
  )[0]
  if (!row) {
    return false
  }
  const rollIsolatedAt = optionalInteger(row, 'roll_isolated_at')
  return (
    rollIsolatedAt !== undefined &&
    integer(row, 'started_at') > rollIsolatedAt &&
    integer(row, 'last_heartbeat_at') > now - context.heartbeatTtlMs &&
    (integer(row, 'capped') === 0 || integer(row, 'holds_nothing') === 1)
  )
}

// The same questions the all-rows path asks before moving an isolated
// incumbent, none of which needs a relay_cells lock.
export async function isolatedIncumbentMayMove(
  context: AssignmentStoreContext,
  database: RelayDatabase,
  identity: AssignmentIdentity,
  existing: SqlRow,
  now: number
): Promise<boolean> {
  const cellId = text(existing, 'cell_id')
  const pinned = await pinnedCellAdmission(database, cellId)
  if (
    await assignmentStrandedOnUnservedCell(
      context,
      database,
      identity,
      existing,
      now,
      pinned?.state
    )
  ) {
    return false
  }
  if (!(await incumbentCellIsolatedForRoll(database, identity, existing, now, undefined, pinned))) {
    return false
  }
  return (
    (await cellIsLive(context, database, cellId, now)) ||
    (await isolatedCellRestartedSinceRoll(context, database, cellId, now))
  )
}
