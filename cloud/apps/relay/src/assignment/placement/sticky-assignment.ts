import {
  ASSIGNMENT_LIMITS,
  mayNormallyReassign
} from '@orca-cloud/relay-contract/assignment-invariants'
import type { RelayRegion } from '@orca-cloud/relay-contract/relay-regions'
import {
  assignmentActivity,
  holdsControlLease,
  requestUnits
} from '../activity/activity-lease-rows.js'
import {
  adjustActivityCount,
  insertPendingControlLease,
  touchAssignment
} from '../activity/activity-lease-writes.js'
import { adjustCellReservationAtomically } from '../activity/cell-reservation-units.js'
import {
  assignmentRowOrBusy,
  type CellInventoryLockMode,
  lockAssignmentActivities,
  lockCellRows,
  withAssignmentLockRetry
} from '../assignment-locks.js'
import { cellFromRow, integer, text } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import {
  assignmentFromRow,
  type AssignmentIdentity,
  type RelayAssignment
} from '../assignment-types.js'
import { cellHasConnectionHeadroom } from './cell-connection-headroom.js'
import { cellIsLive, cellRegion } from './cell-liveness.js'
import {
  assignmentStrandedOnUnservedCell,
  incumbentCellIsolatedForRoll,
  pinnedCellAdmission,
  readPinnedCellId
} from './pinned-cell-admission.js'
import { recordRegionPreference } from './region-preferences.js'
import type { RelayDatabase, SqlRow } from '../../database/database.js'

// About one release round trip from Asia, with margin; see assignStickyOnce.
const STICKY_ASSIGNMENT_ROW_WAIT_MS = 1_000

// Sticky's "re-place me": the host's pin is on a cell isolated for a roll.
type IsolatedPin = { isolatedFrom: { cellId: string; region: RelayRegion } }

export async function assignStickyWithLockRetry(
  context: AssignmentStoreContext,
  identity: AssignmentIdentity,
  lockMode: CellInventoryLockMode,
  preferredRegion?: RelayRegion
): Promise<RelayAssignment | IsolatedPin | null> {
  return await withAssignmentLockRetry(
    async (inventoryFirst) =>
      await assignStickyOnce(context, identity, inventoryFirst, lockMode, preferredRegion)
  )
}

async function assignStickyOnce(
  context: AssignmentStoreContext,
  identity: AssignmentIdentity,
  inventoryFirst: boolean,
  lockMode: CellInventoryLockMode,
  preferredRegion?: RelayRegion
): Promise<RelayAssignment | IsolatedPin | null> {
  const now = context.now()
  await context.reserveModes.reserveModeCells()
  return await context.database.transaction(async (transaction) => {
    const { pinnedCellId, lockedCells, unlockedAdmission, isLiveGeneral } = await readPin(
      context,
      transaction,
      identity,
      { inventoryFirst, lockMode, now }
    )
    const existing = await assignmentRowOrBusy(
      transaction,
      identity,
      isLiveGeneral ? STICKY_ASSIGNMENT_ROW_WAIT_MS : undefined
    )
    if (!existing) {
      return null
    }
    const activityLeases = await lockAssignmentActivities(transaction, identity, true)
    await recordRegionPreference(transaction, identity, preferredRegion, now)
    // A live reserve cell's hosts hold no activity here, so idle is not evidence they left.
    if (
      !(await context.reserveModes.liveReserveCell(text(existing, 'cell_id'), transaction, now)) &&
      mayNormallyReassign(assignmentActivity(existing), now)
    ) {
      return null
    }
    const pinnedAdmission =
      text(existing, 'cell_id') === pinnedCellId
        ? unlockedAdmission
        : await pinnedCellAdmission(transaction, text(existing, 'cell_id'))
    // Why: a stranded host must fall through to placement — re-granting the
    // pinned cell here is what refreshes its own activity and sustains the
    // loop (issue #225).
    if (
      await assignmentStrandedOnUnservedCell(
        context,
        transaction,
        identity,
        existing,
        now,
        pinnedAdmission?.state
      )
    ) {
      return null
    }

    // Fall through before touching the busy draining cell; re-granting its pin refreshes activity and sustains the retry loop.
    if (
      await incumbentCellIsolatedForRoll(
        transaction,
        identity,
        existing,
        now,
        undefined,
        pinnedAdmission
      )
    ) {
      const cellId = text(existing, 'cell_id')
      return { isolatedFrom: { cellId, region: await cellRegion(transaction, cellId) } }
    }

    const currentCellId = text(existing, 'cell_id')
    // The pin moved between the unlocked read and the assignment lock, so the
    // row held is the wrong one. Same recovery as losing the lock: retry.
    if (lockedCells && pinnedCellId !== currentCellId) {
      throw new Error('database_lock_unavailable')
    }
    const hadControl = holdsControlLease(
      activityLeases,
      currentCellId,
      integer(existing, 'assignment_epoch')
    )
    const currentRow = lockedCells
      ? lockedCells.find((row) => text(row, 'cell_id') === currentCellId)
      : await readCellRow(transaction, currentCellId, hadControl)
    if (!currentRow) {
      throw new Error('assigned_cell_missing')
    }
    if (context.requireLiveCells && !(await cellIsLive(context, transaction, currentCellId, now))) {
      return null
    }
    const leaseExpiresAt = now + ASSIGNMENT_LIMITS.activityLeaseMs
    // A reserve cell counts its own controls: the pin is returned with no row written,
    // since the sweeps that would release those units skip this cell.
    if (!hadControl && (await context.reserveModes.mayBeReserveCell(currentCellId, transaction))) {
      return assignmentFromRow(
        identity,
        existing,
        cellFromRow(currentRow, await cellRegion(transaction, currentCellId)),
        leaseExpiresAt
      )
    }
    if (!hadControl && !(await cellHasConnectionHeadroom(context, transaction, currentCellId))) {
      if (requestUnits(existing) === 0) {
        return null
      }
      throw new Error('relay_connection_headroom_exhausted')
    }

    await (hadControl
      ? touchAssignment(transaction, identity, leaseExpiresAt, now)
      : reservePendingControl(context, transaction, identity, {
          cellId: currentCellId,
          row: existing,
          leaseExpiresAt,
          now
        }))
    return assignmentFromRow(
      identity,
      existing,
      cellFromRow(currentRow, await cellRegion(transaction, currentCellId)),
      leaseExpiresAt
    )
  })
}

/** The cell the host is pinned to, read before its assignment row is locked. */
async function readPin(
  context: AssignmentStoreContext,
  transaction: RelayDatabase,
  identity: AssignmentIdentity,
  attempt: { inventoryFirst: boolean; lockMode: CellInventoryLockMode; now: number }
) {
  const { inventoryFirst, lockMode, now } = attempt
  // Legacy-order retry locks only the unlocked pin’s cell before assignment; locking all cells would serialize fleet-wide sticky refreshes.
  const pinnedCellId = await readPinnedCellId(transaction, identity)
  const lockedCells =
    !inventoryFirst || pinnedCellId === undefined
      ? undefined
      : await lockCellRows(transaction, [pinnedCellId], lockMode)
  // One read serves the wait policy, the stranded rule and the roll-isolation
  // check below; issuing it twice inside one sticky transaction is waste.
  const unlockedAdmission =
    pinnedCellId === undefined ? undefined : await pinnedCellAdmission(transaction, pinnedCellId)
  // Wait briefly only for live general-cell releases to avoid the client’s 5s redial gate; never wait while holding cell first, which cycles against host-first release.
  const isLiveGeneral =
    lockedCells === undefined &&
    pinnedCellId !== undefined &&
    unlockedAdmission?.state === 'general' &&
    (await cellIsLive(context, transaction, pinnedCellId, now))
  return { pinnedCellId, lockedCells, unlockedAdmission, isLiveGeneral }
}

/** Locked when a control is about to be added, since that changes the cell's counters. */
async function readCellRow(
  transaction: RelayDatabase,
  cellId: string,
  hadControl: boolean
): Promise<SqlRow | undefined> {
  const sql = `SELECT * FROM relay_cells WHERE cell_id = ?`
  const rows = hadControl
    ? await transaction.query(sql, [cellId])
    : await transaction.queryLocked(sql, [cellId], { failIfUnavailable: true })
  return rows[0]
}

/** Counts the control the host is about to open on its cell. */
async function reservePendingControl(
  context: AssignmentStoreContext,
  transaction: RelayDatabase,
  identity: AssignmentIdentity,
  control: { cellId: string; row: SqlRow; leaseExpiresAt: number; now: number }
): Promise<void> {
  const { cellId, row, leaseExpiresAt, now } = control
  // Delta, not the value read from the snapshot: an absolute write here
  // would clobber any concurrent movement of the same counter.
  await adjustCellReservationAtomically(context, transaction, cellId, 1)
  await adjustActivityCount(transaction, identity, 'control', 1, leaseExpiresAt, now)
  await insertPendingControlLease(
    transaction,
    identity,
    cellId,
    integer(row, 'assignment_epoch'),
    now
  )
}
