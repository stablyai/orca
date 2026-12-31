import { RelayAssignmentRowBusyError } from '../assignment-locks.js'
import { text } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import type { AssignmentPlacement } from './assignment-placement.js'
import { RelayHomeCellUnavailableError } from './cell-liveness.js'

export async function evacuateDeadCells(
  context: AssignmentStoreContext,
  placement: AssignmentPlacement,
  limit = 100
): Promise<number> {
  if (!context.requireLiveCells) {
    return 0
  }
  const cutoff = context.now() - context.heartbeatTtlMs
  const reserveCells = await context.reserveModes.reserveModeCells()
  if (reserveCells === null) {
    return 0
  }
  // A reserve-mode cell that stops heartbeating is unverifiable, never gone: its hosts
  // re-place themselves when their control drops.
  const cellIds = (await deadCellEvacuationCandidates(context, cutoff)).filter(
    (cellId) => !reserveCells.has(cellId)
  )
  // Without candidates, this scans all assignments for nothing (~574ms in production on stale existing-only cells).
  if (cellIds.length === 0) {
    return 0
  }
  const rows = await context.database.query(
    `SELECT assignment.user_id, assignment.relay_host_id, assignment.cell_id
       FROM relay_assignments assignment
       JOIN relay_cells cell ON cell.cell_id = assignment.cell_id
       LEFT JOIN relay_cell_committed_fences committed
         ON committed.cell_id = assignment.cell_id
       LEFT JOIN relay_cell_fence_attempts attempt
         ON attempt.attempt_id = committed.attempt_id
       LEFT JOIN relay_cell_fences fence ON fence.cell_id = assignment.cell_id
       LEFT JOIN relay_cell_runtime runtime ON runtime.cell_id = cell.cell_id
       WHERE (runtime.cell_id IS NULL OR runtime.ready != ? OR runtime.last_heartbeat_at <= ?)
         AND (
           (
             cell.enabled = 1
             AND NOT EXISTS (
               SELECT 1 FROM relay_cell_connection_limits limits
               WHERE limits.cell_id = assignment.cell_id
             )
             AND NOT EXISTS (
               SELECT 1 FROM relay_post_drain_migration_pins pin
               JOIN relay_assignment_migrations migration
                 ON migration.user_id = pin.user_id
                AND migration.relay_host_id = pin.relay_host_id
                AND migration.assignment_epoch = pin.assignment_epoch
               WHERE pin.user_id = assignment.user_id
                 AND pin.relay_host_id = assignment.relay_host_id
                 AND pin.assignment_epoch = assignment.assignment_epoch
                 AND pin.target_cell_id = assignment.cell_id
                 AND migration.completed_at IS NULL
                 AND migration.aborted_at IS NULL
             )
           )
           OR (
             cell.enabled = 0
             AND (
               EXISTS (
                 SELECT 1 FROM relay_cell_connection_limits limits
                 WHERE limits.cell_id = assignment.cell_id
               )
               OR EXISTS (
                 SELECT 1 FROM relay_post_drain_migration_pins pin
                 JOIN relay_assignment_migrations migration
                   ON migration.user_id = pin.user_id
                  AND migration.relay_host_id = pin.relay_host_id
                  AND migration.assignment_epoch = pin.assignment_epoch
                 WHERE pin.user_id = assignment.user_id
                   AND pin.relay_host_id = assignment.relay_host_id
                   AND pin.assignment_epoch = assignment.assignment_epoch
                   AND pin.target_cell_id = assignment.cell_id
                   AND migration.completed_at IS NULL
                   AND migration.aborted_at IS NULL
               )
             )
             AND attempt.completed_at IS NOT NULL
             AND attempt.aborted_at IS NULL
             AND committed.cell_incarnation = runtime.cell_incarnation
             AND fence.cell_incarnation = committed.cell_incarnation
             AND committed.attested_at >= runtime.last_heartbeat_at
             AND committed.expires_at > ?
             AND fence.expires_at > ?
           )
         )
         AND assignment.cell_id IN (${cellIds.map(() => '?').join(', ')})
       ORDER BY assignment.user_id, assignment.relay_host_id LIMIT ?`,
    [1, cutoff, context.now(), context.now(), ...cellIds, limit]
  )
  let moved = 0
  for (const row of rows) {
    try {
      const assignment = await placement.assign(
        { userId: text(row, 'user_id'), relayHostId: text(row, 'relay_host_id') },
        undefined,
        undefined,
        'pool-default'
      )
      if (assignment.cellId !== text(row, 'cell_id')) {
        moved++
      }
    } catch (error) {
      // One unplaceable or busy host must not end the sweep for the rest; a
      // busy host is mid-release and the next tick takes it.
      if (
        !(error instanceof RelayHomeCellUnavailableError) &&
        !(error instanceof RelayAssignmentRowBusyError) &&
        !(error instanceof Error && error.message === 'relay_capacity_exhausted')
      ) {
        throw error
      }
    }
  }
  return moved
}

// The cell-level half of evacuateDeadCells' predicate, so it is a superset: every cell the host
// query could act on is here, and only the per-host pin checks are left out.
async function deadCellEvacuationCandidates(
  context: AssignmentStoreContext,
  cutoff: number
): Promise<string[]> {
  const now = context.now()
  const rows = await context.database.query(
    `SELECT cell.cell_id
       FROM relay_cells cell
       LEFT JOIN relay_cell_committed_fences committed ON committed.cell_id = cell.cell_id
       LEFT JOIN relay_cell_fence_attempts attempt ON attempt.attempt_id = committed.attempt_id
       LEFT JOIN relay_cell_fences fence ON fence.cell_id = cell.cell_id
       LEFT JOIN relay_cell_runtime runtime ON runtime.cell_id = cell.cell_id
       WHERE (runtime.cell_id IS NULL OR runtime.ready != ? OR runtime.last_heartbeat_at <= ?)
         AND (
           (
             cell.enabled = 1
             AND NOT EXISTS (
               SELECT 1 FROM relay_cell_connection_limits limits
               WHERE limits.cell_id = cell.cell_id
             )
           )
           OR (
             cell.enabled = 0
             AND attempt.completed_at IS NOT NULL
             AND attempt.aborted_at IS NULL
             AND committed.cell_incarnation = runtime.cell_incarnation
             AND fence.cell_incarnation = committed.cell_incarnation
             AND committed.attested_at >= runtime.last_heartbeat_at
             AND committed.expires_at > ?
             AND fence.expires_at > ?
           )
         )
       ORDER BY cell.cell_id`,
    [1, cutoff, now, now]
  )
  return rows.map((row) => text(row, 'cell_id'))
}
