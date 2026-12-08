import type { OrchestrationDb } from '../db/orchestration-db'
import type { DispatchContextRow } from '../db/orchestration-records'
import {
  directSubordinateSeatIds,
  formatSeatLabel,
  recordAndThrowHierarchyRefusal,
  resolveHierarchyExpectedRoute
} from './chart-topology-policy'

export function assertHierarchyWorkerStartAllowed(
  db: OrchestrationDb,
  input: {
    runId: string
    creatorDispatch: DispatchContextRow
    targetTaskId?: string
  }
): void {
  if (!db.hasAnyRunBlueprints()) {
    return
  }
  const runBlueprint = db.getRunBlueprint(input.runId)
  if (!runBlueprint || runBlueprint.shape !== 'hierarchy') {
    return
  }
  const fromSeat = db.findSeatByIdentity(input.runId, {
    dispatchId: input.creatorDispatch.id,
    agentHandle: input.creatorDispatch.assignee_handle,
    orcaSessionId: input.creatorDispatch.assignee_orca_session_id
  })
  if (!fromSeat) {
    return
  }

  const { blueprint } = runBlueprint
  const seatById = new Map(blueprint.seats.map((s) => [s.id, s]))
  const fromSeatDef = seatById.get(fromSeat.seatId)
  const expectedRoute = resolveHierarchyExpectedRoute(blueprint, fromSeat.seatId)
  const subordinateIds = directSubordinateSeatIds(blueprint, fromSeat.seatId)
  const fromHandle =
    input.creatorDispatch.assignee_handle ??
    input.creatorDispatch.assignee_orca_session_id ??
    fromSeat.seatId

  if (fromSeatDef?.chainEndsHere) {
    recordAndThrowHierarchyRefusal(db, {
      runId: input.runId,
      fromSeatId: fromSeat.seatId,
      toSeatId: null,
      fromHandle,
      toHandle: input.targetTaskId ?? 'worker-start',
      attemptedAction: 'worker_start',
      expectedRoute,
      reason: `Seat ${formatSeatLabel(fromSeatDef)} is marked chainEndsHere and cannot spawn subordinate workers.`
    })
  }
  if (subordinateIds.length === 0) {
    recordAndThrowHierarchyRefusal(db, {
      runId: input.runId,
      fromSeatId: fromSeat.seatId,
      toSeatId: null,
      fromHandle,
      toHandle: input.targetTaskId ?? 'worker-start',
      attemptedAction: 'worker_start',
      expectedRoute,
      reason: `Leaf seat ${fromSeatDef ? formatSeatLabel(fromSeatDef) : fromSeat.seatId} has no subordinate seats in the chart.`
    })
  }
  if (input.targetTaskId) {
    const targetBinding = db
      .listSeatBindings(input.runId)
      .find((b) => b.taskId === input.targetTaskId)
    if (targetBinding && !subordinateIds.includes(targetBinding.seatId)) {
      const targetDef = seatById.get(targetBinding.seatId)
      recordAndThrowHierarchyRefusal(db, {
        runId: input.runId,
        fromSeatId: fromSeat.seatId,
        toSeatId: targetBinding.seatId,
        fromHandle,
        toHandle: input.targetTaskId,
        attemptedAction: 'worker_start',
        expectedRoute,
        reason: `Seat ${fromSeatDef ? formatSeatLabel(fromSeatDef) : fromSeat.seatId} cannot start non-subordinate seat ${targetDef ? formatSeatLabel(targetDef) : targetBinding.seatId}.`
      })
    }
  }
}
