import { reconcileReservationAccounting } from '../activity/reservation-accounting.js'
import { integer, text } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import type { AssignmentIdentity } from '../assignment-types.js'
import { prepareRegisteredCellSupersession } from './cell-supersession-preparation.js'
import { supersedeRegisteredEvacuation } from './evacuation-supersession.js'

export async function supersedeRegisteredCellEvacuations(
  context: AssignmentStoreContext,
  sourceCellId: string,
  currentTargetCellId: string,
  replacementTargetCellId: string,
  limit: number
): Promise<number> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new Error('invalid_evacuation_limit')
  }
  const rows = await context.database.query(
    `SELECT user_id, relay_host_id, assignment_epoch
       FROM relay_assignment_migrations
       WHERE source_cell_id = ? AND target_cell_id = ?
         AND target_registered_at IS NOT NULL
         AND completed_at IS NULL AND aborted_at IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM relay_assignment_migrations earlier
           WHERE earlier.user_id = relay_assignment_migrations.user_id
             AND earlier.relay_host_id = relay_assignment_migrations.relay_host_id
             AND earlier.source_cell_id = relay_assignment_migrations.source_cell_id
             AND earlier.target_cell_id = relay_assignment_migrations.target_cell_id
             AND earlier.target_registered_at IS NOT NULL
             AND earlier.completed_at IS NULL AND earlier.aborted_at IS NULL
             AND earlier.assignment_epoch < relay_assignment_migrations.assignment_epoch
         )
       ORDER BY user_id, relay_host_id, assignment_epoch
       LIMIT ?`,
    [sourceCellId, currentTargetCellId, limit]
  )
  let superseded = 0
  let reconciledAccounting = false
  for (const row of rows) {
    const identity = {
      userId: text(row, 'user_id'),
      relayHostId: text(row, 'relay_host_id')
    }
    const input = {
      assignmentEpoch: integer(row, 'assignment_epoch'),
      sourceCellId,
      currentTargetCellId,
      replacementTargetCellId
    }
    const prepared = await prepareRegisteredCellSupersession(context, identity, input)
    if (prepared.retired) {
      input.assignmentEpoch = integer(row, 'assignment_epoch')
      await supersedeRegisteredEvacuation(context, identity, input)
      superseded++
      continue
    }
    input.assignmentEpoch = prepared.assignmentEpoch
    try {
      await supersedeRegisteredEvacuation(context, identity, input)
    } catch (error) {
      if (error instanceof Error && error.message === 'migration_activity_topology_mismatch') {
        const preservedActivityCellIds = await additionalActivityCellIds(
          context,
          identity,
          sourceCellId,
          currentTargetCellId
        )
        if (
          preservedActivityCellIds.length === 0 ||
          preservedActivityCellIds.includes(replacementTargetCellId)
        ) {
          throw error
        }
        await reconcileReservationAccounting(context, sourceCellId, currentTargetCellId)
        await reconcileReservationAccounting(context, sourceCellId, replacementTargetCellId)
        for (const cellId of preservedActivityCellIds) {
          await reconcileReservationAccounting(context, sourceCellId, cellId)
        }
        await supersedeRegisteredEvacuation(context, identity, input, preservedActivityCellIds)
        superseded++
        continue
      }
      if (
        reconciledAccounting ||
        !(error instanceof Error) ||
        error.message !== 'migration_cell_reservation_accounting_mismatch'
      ) {
        throw error
      }
      await reconcileReservationAccounting(context, sourceCellId, currentTargetCellId)
      await reconcileReservationAccounting(context, sourceCellId, replacementTargetCellId)
      reconciledAccounting = true
      await supersedeRegisteredEvacuation(context, identity, input)
    }
    superseded++
  }
  return superseded
}

async function additionalActivityCellIds(
  context: AssignmentStoreContext,
  identity: AssignmentIdentity,
  sourceCellId: string,
  currentTargetCellId: string
): Promise<string[]> {
  const rows = await context.database.query(
    `SELECT DISTINCT cell_id FROM relay_assignment_activity_leases
       WHERE user_id = ? AND relay_host_id = ?
         AND cell_id NOT IN (?, ?)
       ORDER BY cell_id`,
    [identity.userId, identity.relayHostId, sourceCellId, currentTargetCellId]
  )
  return rows.map((row) => text(row, 'cell_id'))
}
