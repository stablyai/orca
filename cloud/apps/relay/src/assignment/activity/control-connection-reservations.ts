import { randomUUID } from 'node:crypto'
import { text } from '../assignment-rows.js'
import type { AssignmentIdentity } from '../assignment-types.js'
import type { RelayDatabase } from '../../database/database.js'

export async function insertControlConnectionReservation(
  database: RelayDatabase,
  identity: AssignmentIdentity,
  cellId: string,
  assignmentEpoch: number,
  timeoutAt: number,
  now: number
): Promise<void> {
  const existing = await database.queryLocked(
    `SELECT reservation_id
       FROM relay_control_connection_reservations
       WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?
         AND cell_id = ? AND state IN ('reserved', 'late-arrival-debt')
         AND claim_activity_id IS NULL
       ORDER BY created_at ASC, reservation_id ASC
       LIMIT 1`,
    [identity.userId, identity.relayHostId, assignmentEpoch, cellId]
  )
  if (existing.length > 0) {
    return
  }
  const reservationId = randomUUID()
  await database.query(
    `INSERT INTO relay_control_connection_reservations
       (reservation_id, idempotency_key, user_id, relay_host_id,
        assignment_epoch, cell_id, state, inclusion_watermark,
        claim_activity_id, created_at, timeout_at, claimed_at, released_at,
        updated_at)
       SELECT ?, ?, ?, ?, ?, ?, 'reserved', NULL, NULL, ?, ?, NULL, NULL, ?
       FROM relay_cell_connection_limits WHERE cell_id = ?`,
    [
      reservationId,
      reservationId,
      identity.userId,
      identity.relayHostId,
      assignmentEpoch,
      cellId,
      now,
      timeoutAt,
      now,
      cellId
    ]
  )
}

export async function refreshPendingControlReservation(
  database: RelayDatabase,
  identity: AssignmentIdentity,
  cellId: string,
  assignmentEpoch: number,
  timeoutAt: number,
  now: number
): Promise<void> {
  await database.query(
    `UPDATE relay_control_connection_reservations
       SET state = 'reserved', timeout_at = ?, updated_at = ?
       WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?
         AND cell_id = ? AND state IN ('reserved', 'late-arrival-debt')
         AND claim_activity_id IS NULL`,
    [timeoutAt, now, identity.userId, identity.relayHostId, assignmentEpoch, cellId]
  )
}

export async function claimControlConnectionReservation(
  database: RelayDatabase,
  identity: AssignmentIdentity,
  cellId: string,
  assignmentEpoch: number,
  activityId: string,
  inclusionWatermark: number | undefined,
  now: number
): Promise<void> {
  await database.query(
    `UPDATE relay_control_connection_reservations
       SET claim_activity_id = ?, updated_at = ?
       WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?
         AND cell_id = ? AND state = 'claimed'
         AND claim_activity_id IS NOT NULL AND claim_activity_id <> ?`,
    [activityId, now, identity.userId, identity.relayHostId, assignmentEpoch, cellId, activityId]
  )
  // Released claim IDs are history; treating them as live leaves same-generation reconnect reservations unclaimable, decaying into debt while already enforced.
  const alreadyClaimed = await database.queryLocked(
    `SELECT reservation_id FROM relay_control_connection_reservations
       WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?
         AND cell_id = ? AND claim_activity_id = ? AND state <> 'released'
       ORDER BY created_at ASC, reservation_id ASC`,
    [identity.userId, identity.relayHostId, assignmentEpoch, cellId, activityId]
  )
  if (alreadyClaimed.length > 0) {
    return
  }
  const reservation = (
    await database.queryLocked(
      `SELECT * FROM relay_control_connection_reservations
         WHERE user_id = ? AND relay_host_id = ? AND assignment_epoch = ?
           AND cell_id = ? AND state IN ('reserved', 'late-arrival-debt')
           AND claim_activity_id IS NULL
         ORDER BY created_at ASC, reservation_id ASC`,
      [identity.userId, identity.relayHostId, assignmentEpoch, cellId]
    )
  )[0]
  if (!reservation) {
    return
  }
  await database.query(
    `UPDATE relay_control_connection_reservations
       SET state = 'claimed', inclusion_watermark = ?, claim_activity_id = ?,
         claimed_at = ?, updated_at = ?
       WHERE reservation_id = ?`,
    [inclusionWatermark, activityId, now, now, text(reservation, 'reservation_id')]
  )
}

export async function releaseSupersededControlConnectionReservations(
  database: RelayDatabase,
  identity: AssignmentIdentity,
  cellId: string,
  assignmentEpoch: number,
  now: number
): Promise<void> {
  await database.query(
    `UPDATE relay_control_connection_reservations
       SET state = 'released', released_at = ?, updated_at = ?
       WHERE user_id = ? AND relay_host_id = ? AND cell_id = ?
         AND assignment_epoch = ? AND state <> 'released'`,
    [now, now, identity.userId, identity.relayHostId, cellId, assignmentEpoch]
  )
}
