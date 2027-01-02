import { activityLeaseById, requestUnits } from './activity-lease-rows.js'
import { removeActivityLease } from './activity-lease-writes.js'
import { adjustCellReservation } from './cell-reservation-units.js'
import {
  assignmentRow,
  isDatabaseLockUnavailable,
  lockAssignmentActivities,
  lockCellInventory
} from '../assignment-locks.js'
import { integer, text } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'

// Retain headroom for shortly late controls (10s attach/30s orphan grace), then retire debt or absent hosts exhaust fleet capacity.
const LATE_ARRIVAL_DEBT_RETENTION_MS = 10 * 60 * 1_000

// `cell_id NOT IN (...)` for the reserve-mode cells, or nothing when there are none.
function excludeCellsSql(column: string, cellIds: readonly string[]): string {
  return cellIds.length === 0 ? '' : ` AND ${column} NOT IN (${cellIds.map(() => '?').join(', ')})`
}

export async function releaseExpiredActivityLeases(
  context: AssignmentStoreContext
): Promise<number> {
  const reserveCells = await context.reserveModes.reserveModeCells()
  if (reserveCells === null) {
    return 0
  }
  const now = context.now()
  await context.database.query(
    `UPDATE relay_control_connection_reservations
       SET state = 'late-arrival-debt', updated_at = ?
       WHERE state = 'reserved' AND timeout_at <= ?`,
    [now, now]
  )
  await context.database.query(
    `UPDATE relay_control_connection_reservations
       SET state = 'released', released_at = ?, updated_at = ?
       WHERE state = 'late-arrival-debt'
         AND claim_activity_id IS NULL
         AND timeout_at <= ?`,
    [now, now, now - LATE_ARRIVAL_DEBT_RETENTION_MS]
  )
  const candidates = await context.database.query(
    `SELECT user_id, relay_host_id, activity_id
       FROM relay_assignment_activity_leases lease
       WHERE expires_at <= ?${excludeCellsSql('lease.cell_id', [...reserveCells])}
         AND NOT EXISTS (
           SELECT 1 FROM relay_region_rehome_attempts rehome
           WHERE rehome.user_id = lease.user_id
             AND rehome.relay_host_id = lease.relay_host_id
             AND rehome.completed_at IS NULL AND rehome.aborted_at IS NULL
             AND lease.activity_id IN (
               'control-pending:' || CAST(rehome.assignment_epoch AS TEXT),
               'migration:' || CAST(rehome.assignment_epoch AS TEXT)
             )
         )
         AND NOT EXISTS (
           SELECT 1 FROM relay_post_drain_migration_pins pin
           JOIN relay_assignment_migrations migration
             ON migration.user_id = pin.user_id
            AND migration.relay_host_id = pin.relay_host_id
            AND migration.assignment_epoch = pin.assignment_epoch
           WHERE pin.user_id = lease.user_id
             AND pin.relay_host_id = lease.relay_host_id
             AND migration.completed_at IS NULL
             AND migration.aborted_at IS NULL
             AND lease.activity_id IN (
               'control-pending:' || CAST(pin.assignment_epoch AS TEXT),
               'migration:' || CAST(pin.assignment_epoch AS TEXT)
             )
         )`,
    [now, ...reserveCells]
  )
  let released = 0
  for (const candidate of candidates) {
    let didRelease: boolean
    try {
      didRelease = await context.database.transaction(async (transaction) => {
        const identity = {
          userId: text(candidate, 'user_id'),
          relayHostId: text(candidate, 'relay_host_id')
        }
        // Recheck under assignment-first locks so concurrent renewals win; multiple directors skip busy rows instead of reaping refreshed leases or retrying contention.
        await assignmentRow(transaction, identity, true)
        const activityLeases = await lockAssignmentActivities(transaction, identity, true)
        const lease = activityLeaseById(activityLeases, text(candidate, 'activity_id'))
        if (!lease || integer(lease, 'expires_at') > now) {
          return false
        }
        await lockCellInventory(transaction, 'nowait')
        await removeActivityLease(context, transaction, identity, lease, now)
        return true
      })
    } catch (error) {
      // Released cell images can still hold their legacy cell-first lock;
      // expiry is durable, so a later maintenance sweep can safely retry it.
      if (isDatabaseLockUnavailable(error)) {
        continue
      }
      throw error
    }
    if (didRelease) {
      released++
    }
  }
  return released
}

export async function releaseExpiredActivity(context: AssignmentStoreContext): Promise<number> {
  const reserveCells = await context.reserveModes.reserveModeCells()
  if (reserveCells === null) {
    return 0
  }
  const now = context.now()
  try {
    return await context.database.transaction(async (transaction) => {
      // Only counters no lease backs. A host's leases can sit on more than
      // one cell, and the lease sweep takes each one's units off its own.
      const expired = await transaction.queryLocked(
        `SELECT * FROM relay_assignments WHERE lease_expires_at <= ?${excludeCellsSql(
          'relay_assignments.cell_id',
          [...reserveCells]
        )} AND
           (reserved_controls > 0 OR reserved_splices > 0 OR reserved_invites > 0 OR
            pending_installs > 0 OR pending_confirmations > 0 OR migration_leases > 0)
           AND NOT EXISTS (
             SELECT 1 FROM relay_assignment_activity_leases lease
             WHERE lease.user_id = relay_assignments.user_id
               AND lease.relay_host_id = relay_assignments.relay_host_id
           )
           AND NOT EXISTS (
             SELECT 1 FROM relay_region_rehome_attempts rehome
             WHERE rehome.user_id = relay_assignments.user_id
               AND rehome.relay_host_id = relay_assignments.relay_host_id
               AND rehome.completed_at IS NULL AND rehome.aborted_at IS NULL
           )
           AND NOT EXISTS (
             SELECT 1 FROM relay_post_drain_migration_pins pin
             JOIN relay_assignment_migrations migration
               ON migration.user_id = pin.user_id
              AND migration.relay_host_id = pin.relay_host_id
              AND migration.assignment_epoch = pin.assignment_epoch
             WHERE pin.user_id = relay_assignments.user_id
               AND pin.relay_host_id = relay_assignments.relay_host_id
               AND migration.completed_at IS NULL
               AND migration.aborted_at IS NULL
           )
           ORDER BY user_id, relay_host_id`,
        [now, ...reserveCells],
        { failIfUnavailable: true }
      )
      if (expired.length > 0) {
        await lockCellInventory(transaction, 'nowait')
      }
      for (const row of expired) {
        await adjustCellReservation(context, transaction, text(row, 'cell_id'), -requestUnits(row))
        await transaction.query(
          `UPDATE relay_assignments SET reserved_controls = 0, reserved_splices = 0,
             reserved_invites = 0, pending_installs = 0, pending_confirmations = 0,
             migration_leases = 0
             WHERE user_id = ? AND relay_host_id = ?`,
          [text(row, 'user_id'), text(row, 'relay_host_id')]
        )
      }
      return expired.length
    })
  } catch (error) {
    // Aggregate expiry is reconstructible from durable leases; never wait
    // long enough to form a mixed-version cell/assignment lock cycle.
    if (isDatabaseLockUnavailable(error)) {
      return 0
    }
    throw error
  }
}
