import { ASSIGNMENT_LIMITS } from '@orca-cloud/relay-contract/assignment-invariants'
import {
  activityCounts,
  leaseRequestUnits,
  leaseUnitsByCell,
  requestUnits
} from '../activity/activity-lease-rows.js'
import { insertPendingControlLease } from '../activity/activity-lease-writes.js'
import { adjustCellReservation } from '../activity/cell-reservation-units.js'
import { releaseSupersededControlConnectionReservations } from '../activity/control-connection-reservations.js'
import { type CellRow, integer, text } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import type { AssignmentIdentity } from '../assignment-types.js'
import type { RelayDatabase, SqlRow } from '../../database/database.js'

// Books the target, settles what the host still held, and moves its assignment row.
export async function writePlacement(
  context: AssignmentStoreContext,
  transaction: RelayDatabase,
  identity: AssignmentIdentity,
  placement: {
    existing: SqlRow | undefined
    activityLeases: SqlRow[]
    deletesLeases: boolean
    target: CellRow
    epochFloor: number
    now: number
  }
): Promise<{ assignmentEpoch: number; leaseExpiresAt: number }> {
  const { existing, activityLeases, deletesLeases, target, epochFloor, now } = placement
  const keptLeases = deletesLeases ? [] : activityLeases
  if (existing) {
    const unbackedUnits = requestUnits(existing) - leaseRequestUnits(activityLeases)
    if (unbackedUnits > 0) {
      await adjustCellReservation(context, transaction, text(existing, 'cell_id'), -unbackedUnits)
    }
    if (deletesLeases) {
      // Dead/fenced incarnations have no drainable work; stranded leases are unclaimed loop artifacts. Delete them so late expiry cannot decrement replacements.
      for (const [cellId, units] of leaseUnitsByCell(activityLeases)) {
        await adjustCellReservation(context, transaction, cellId, -units)
      }
      await transaction.query(
        `DELETE FROM relay_assignment_activity_leases
             WHERE user_id = ? AND relay_host_id = ?`,
        [identity.userId, identity.relayHostId]
      )
    }
  }
  await adjustCellReservation(context, transaction, target.cellId, 1)
  // A host that left a reserve-mode cell inside the ledger's lag never reuses an epoch.
  const assignmentEpoch =
    Math.max(existing ? integer(existing, 'assignment_epoch') : 0, epochFloor) + 1
  // Counters follow the leases the host still holds, plus the new control.
  const counts = activityCounts(keptLeases)
  counts.control += 1
  const leaseExpiresAt = now + ASSIGNMENT_LIMITS.activityLeaseMs
  await transaction.query(
    `INSERT INTO relay_assignments
         (user_id, relay_host_id, cell_id, assignment_epoch, lease_expires_at,
          last_activity_at, reserved_controls, reserved_splices, reserved_invites,
          pending_installs, pending_confirmations, migration_leases)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_id, relay_host_id) DO UPDATE SET
           cell_id = excluded.cell_id,
           assignment_epoch = excluded.assignment_epoch,
           lease_expires_at = excluded.lease_expires_at,
           last_activity_at = excluded.last_activity_at,
           reserved_controls = excluded.reserved_controls,
           reserved_splices = excluded.reserved_splices,
           reserved_invites = excluded.reserved_invites,
           pending_installs = excluded.pending_installs,
           pending_confirmations = excluded.pending_confirmations,
           migration_leases = excluded.migration_leases`,
    [
      identity.userId,
      identity.relayHostId,
      target.cellId,
      assignmentEpoch,
      // Not before a kept lease expires: aggregate expiry keys off this.
      Math.max(leaseExpiresAt, ...keptLeases.map((lease) => integer(lease, 'expires_at'))),
      now,
      counts.control,
      counts.splice,
      counts.invite,
      counts.install,
      counts.confirmation,
      counts.migration
    ]
  )
  if (existing) {
    await releaseSupersededControlConnectionReservations(
      transaction,
      identity,
      text(existing, 'cell_id'),
      integer(existing, 'assignment_epoch'),
      now
    )
  }
  await insertPendingControlLease(transaction, identity, target.cellId, assignmentEpoch, now)
  return { assignmentEpoch, leaseExpiresAt }
}
