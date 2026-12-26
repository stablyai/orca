import { reconcileReservationAccounting } from '../activity/reservation-accounting.js'
import { integer, optionalInteger, optionalText, text } from '../assignment-rows.js'
import type { AssignmentStoreContext } from '../assignment-store-context.js'
import { completeEvacuationFromDeadSource } from './dead-source-completion.js'
import { activeCellMigrations, completeEvacuation } from './evacuation-completion.js'
import { isIncompleteMigration } from './migration-checks.js'
import { cellHasActiveFence } from '../../cell/fences/cell-fences.js'
import type { SqlRow } from '../../database/database.js'

export type CellEvacuationStatus = {
  inProgress: number
  oldestExpiresAt: number | null
  oldestRemainingMs: number | null
  targetRegistered: number
  registeredSourceActive: number
  registeredCompletable: number
  registeredTargetInactive: number
  completed: number
  blocked: number
  expiredUnregistered: number
  repairableExpiredUnregistered: number
  abortableExpiredUnregistered: number
  blockedExpiredUnregistered: number
  blockedExpiredOnNewerTargetAssignment: number
}

export async function cellEvacuationStatus(
  context: AssignmentStoreContext,
  sourceCellId: string,
  targetCellId: string,
  completeReady: boolean
): Promise<CellEvacuationStatus> {
  await context.reserveModes.refuseReserveCell(sourceCellId)
  await context.reserveModes.refuseReserveCell(targetCellId)
  let completed = 0
  let blocked = 0
  const sourceFenced = await cellHasActiveFence(context, sourceCellId)
  if (completeReady) {
    const candidates = await activeCellMigrations(context, sourceCellId, targetCellId)
    for (const [index, row] of candidates.entries()) {
      try {
        const identity = {
          userId: text(row, 'user_id'),
          relayHostId: text(row, 'relay_host_id')
        }
        const assignmentEpoch = integer(row, 'assignment_epoch')
        await (sourceFenced
          ? completeEvacuationFromDeadSource(context, identity, {
              assignmentEpoch,
              sourceCellId,
              targetCellId
            })
          : completeEvacuation(context, identity, assignmentEpoch))
        completed++
      } catch (error) {
        if (error instanceof Error && error.message === 'migration_cell_inventory_busy') {
          blocked += candidates.length - index
          break
        }
        if (isIncompleteMigration(error)) {
          blocked++
        } else if (!(error instanceof Error && error.message === 'migration_not_found')) {
          throw error
        }
      }
    }
  }
  const active = await activeCellMigrations(context, sourceCellId, targetCellId)
  const oldestExpiresAt =
    active.length === 0 ? null : Math.min(...active.map((row) => integer(row, 'expires_at')))
  if (completeReady && active.length === 0) {
    await reconcileReservationAccounting(context, sourceCellId, targetCellId)
  }
  const registered = active.filter(
    (row) => optionalInteger(row, 'target_registered_at') !== undefined
  )
  const registeredSourceActive = registered.filter(
    (row) => integer(row, 'source_activity_units') > 0
  ).length
  const registeredCompletable = registered.filter(
    (row) =>
      integer(row, 'source_activity_units') === 0 && integer(row, 'target_control_current') === 1
  ).length
  const registeredTargetInactive = registered.filter(
    (row) =>
      integer(row, 'source_activity_units') === 0 && integer(row, 'target_control_current') === 0
  ).length
  const expiredUnregistered = active.filter(
    (row) =>
      optionalInteger(row, 'target_registered_at') === undefined &&
      integer(row, 'expires_at') <= context.now()
  )
  const repairableExpiredUnregistered = expiredUnregistered.filter((row) =>
    migrationHasExactActiveTarget(row, targetCellId)
  ).length
  const abortableExpiredUnregistered = expiredUnregistered.filter(
    (row) => integer(row, 'target_control_active') === 0
  ).length
  const blockedExpiredUnregistered =
    expiredUnregistered.length - repairableExpiredUnregistered - abortableExpiredUnregistered
  return {
    inProgress: active.length,
    oldestExpiresAt,
    oldestRemainingMs: oldestExpiresAt === null ? null : oldestExpiresAt - context.now(),
    targetRegistered: registered.length,
    registeredSourceActive,
    registeredCompletable,
    registeredTargetInactive,
    completed,
    blocked,
    expiredUnregistered: expiredUnregistered.length,
    repairableExpiredUnregistered,
    abortableExpiredUnregistered,
    blockedExpiredUnregistered,
    blockedExpiredOnNewerTargetAssignment: expiredUnregistered.filter(
      (row) =>
        integer(row, 'target_control_active') === 1 &&
        optionalText(row, 'current_cell_id') === targetCellId &&
        (optionalInteger(row, 'current_assignment_epoch') ?? 0) > integer(row, 'assignment_epoch')
    ).length
  }
}

function migrationHasExactActiveTarget(row: SqlRow, targetCellId: string): boolean {
  return (
    integer(row, 'target_control_active') === 1 &&
    optionalText(row, 'current_cell_id') === targetCellId &&
    optionalInteger(row, 'current_assignment_epoch') === integer(row, 'assignment_epoch')
  )
}
