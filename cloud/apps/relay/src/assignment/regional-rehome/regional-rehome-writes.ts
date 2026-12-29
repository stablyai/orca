import { ASSIGNMENT_LIMITS } from '@orca-cloud/relay-contract/assignment-invariants'
import type { RelayRegion } from '@orca-cloud/relay-contract/relay-regions'
import { migrationActivityId, pendingControlActivityId } from '../activity/activity-lease-rows.js'
import { insertControlConnectionReservation } from '../activity/control-connection-reservations.js'
import { integer, text } from '../assignment-rows.js'
import type { AssignmentIdentity } from '../assignment-types.js'
import type { RegionalRehomeStartInput } from './regional-rehome-start.js'
import type { RelayDatabase, SqlRow } from '../../database/database.js'

type RegionalRehomeAttempt = AssignmentIdentity & {
  attemptId: string
  preferredRegion: RelayRegion
  sourceCellId: string
  sourceCellUrl: string
  sourceCellIncarnation: string
  targetCellId: string
  targetCellIncarnation: string
  previousEpoch: number
  assignmentEpoch: number
  drainGraceMs: number
  sendAttempts: number
}

export type StartedRegionalRehome = Omit<RegionalRehomeAttempt, 'sendAttempts'> & {
  targetReservedUnits: number
}

export async function writeRegionalRehomeMove(
  transaction: RelayDatabase,
  input: Pick<
    RegionalRehomeStartInput,
    'identity' | 'sourceCellId' | 'drainGraceMs' | 'now' | 'idleRequest'
  >,
  move: {
    assignment: SqlRow
    preferredRegion: RelayRegion
    source: SqlRow
    sourceRuntime: SqlRow
    sourceRequestUnits: number
    target: SqlRow
    targetReservedUnits: number
    runtimes: readonly SqlRow[]
  }
): Promise<StartedRegionalRehome> {
  const {
    assignment,
    preferredRegion,
    source,
    sourceRuntime,
    sourceRequestUnits,
    target,
    targetReservedUnits,
    runtimes
  } = move
  const targetCellId = text(target, 'cell_id')
  const targetRuntime = runtimes.find((runtime) => text(runtime, 'cell_id') === targetCellId)!
  const previousEpoch = integer(assignment, 'assignment_epoch')
  const assignmentEpoch = previousEpoch + 1
  const expiresAt = input.now + ASSIGNMENT_LIMITS.migrationLeaseMs
  await transaction.query(
    `UPDATE relay_assignments SET cell_id = ?, assignment_epoch = ?,
         reserved_controls = reserved_controls + 1,
         migration_leases = migration_leases + 1,
         lease_expires_at = ?, last_activity_at = ?
       WHERE user_id = ? AND relay_host_id = ?`,
    [
      targetCellId,
      assignmentEpoch,
      expiresAt,
      input.now,
      input.identity.userId,
      input.identity.relayHostId
    ]
  )
  await transaction.query(
    `INSERT INTO relay_assignment_activity_leases
       (user_id, relay_host_id, activity_id, activity_kind, cell_id,
        request_units, expires_at, updated_at)
       VALUES (?, ?, ?, 'control', ?, 1, ?, ?),
              (?, ?, ?, 'migration', ?, ?, ?, ?)`,
    [
      input.identity.userId,
      input.identity.relayHostId,
      pendingControlActivityId(assignmentEpoch),
      targetCellId,
      expiresAt,
      input.now,
      input.identity.userId,
      input.identity.relayHostId,
      migrationActivityId(assignmentEpoch),
      targetCellId,
      sourceRequestUnits,
      expiresAt,
      input.now
    ]
  )
  await insertControlConnectionReservation(
    transaction,
    input.identity,
    targetCellId,
    assignmentEpoch,
    expiresAt,
    input.now
  )
  await transaction.query(
    `INSERT INTO relay_assignment_migrations
       (user_id, relay_host_id, source_cell_id, target_cell_id,
        previous_epoch, assignment_epoch, source_request_units,
        target_reserved_units, expires_at, target_registered_at,
        completed_at, aborted_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`,
    [
      input.identity.userId,
      input.identity.relayHostId,
      input.sourceCellId,
      targetCellId,
      previousEpoch,
      assignmentEpoch,
      sourceRequestUnits,
      targetReservedUnits,
      expiresAt,
      input.now,
      input.now
    ]
  )
  await transaction.query(
    `INSERT INTO relay_assignment_migration_incarnations
       (user_id, relay_host_id, assignment_epoch, source_cell_incarnation,
        target_cell_incarnation)
       VALUES (?, ?, ?, ?, ?)`,
    [
      input.identity.userId,
      input.identity.relayHostId,
      assignmentEpoch,
      text(sourceRuntime, 'cell_incarnation'),
      text(targetRuntime, 'cell_incarnation')
    ]
  )
  const attemptId = input.idleRequest.attemptId
  await transaction.query(
    `INSERT INTO relay_region_rehome_attempts
       (attempt_id, user_id, relay_host_id, preferred_region,
        source_cell_id, source_cell_incarnation, target_cell_id,
        target_cell_incarnation, previous_epoch, assignment_epoch,
        drain_grace_ms, send_attempts, last_send_attempt_at,
        drain_receipt_at, drain_outcome, completed_at, aborted_at,
        created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL,
         NULL, NULL, NULL, NULL, ?, ?)`,
    [
      attemptId,
      input.identity.userId,
      input.identity.relayHostId,
      preferredRegion,
      input.sourceCellId,
      text(sourceRuntime, 'cell_incarnation'),
      targetCellId,
      text(targetRuntime, 'cell_incarnation'),
      previousEpoch,
      assignmentEpoch,
      input.drainGraceMs,
      input.now,
      input.now
    ]
  )
  await transaction.query(
    `UPDATE relay_region_rehome_attempts SET source_generation = ? WHERE attempt_id = ?`,
    [input.idleRequest.sourceGeneration, attemptId]
  )
  return {
    ...input.identity,
    attemptId,
    preferredRegion,
    sourceCellId: input.sourceCellId,
    sourceCellUrl: text(source, 'cell_url'),
    sourceCellIncarnation: text(sourceRuntime, 'cell_incarnation'),
    targetCellId,
    targetCellIncarnation: text(targetRuntime, 'cell_incarnation'),
    previousEpoch,
    assignmentEpoch,
    drainGraceMs: input.drainGraceMs,
    targetReservedUnits
  }
}
