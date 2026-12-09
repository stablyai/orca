import type { OrchestrationDb } from '../db/orchestration-db'
import type { DispatchContextRow, TaskRow } from '../db/orchestration-records'
import {
  directSubordinateSeatIds,
  formatSeatLabel,
  recordAndThrowHierarchyRefusal,
  resolveHierarchyExpectedRoute
} from './chart-topology-policy'

export function isDeclaredHierarchySubordinateFirstLaunch(
  db: OrchestrationDb,
  creatorDispatch: Pick<
    DispatchContextRow,
    'id' | 'run_id' | 'assignee_handle' | 'assignee_orca_session_id'
  >,
  task: Pick<TaskRow, 'id'> & Partial<Pick<TaskRow, 'status' | 'run_id'>>
): boolean {
  if (!db.hasAnyRunBlueprints()) {
    return false
  }
  if (task.run_id && task.run_id !== creatorDispatch.run_id) {
    return false
  }
  if (task.status !== 'pending' && task.status !== 'ready') {
    return false
  }
  const runBlueprint = db.getRunBlueprint(creatorDispatch.run_id)
  if (!runBlueprint || runBlueprint.shape !== 'hierarchy') {
    return false
  }
  const fromSeat = db.findSeatByIdentity(creatorDispatch.run_id, {
    dispatchId: creatorDispatch.id,
    agentHandle: creatorDispatch.assignee_handle,
    orcaSessionId: creatorDispatch.assignee_orca_session_id
  })
  if (!fromSeat) {
    return false
  }
  const targetBinding = db
    .listSeatBindings(creatorDispatch.run_id)
    .find((b) => b.taskId === task.id)
  if (!targetBinding) {
    return false
  }
  return directSubordinateSeatIds(runBlueprint.blueprint, fromSeat.seatId).includes(
    targetBinding.seatId
  )
}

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
  if (!input.targetTaskId) {
    recordAndThrowHierarchyRefusal(db, {
      runId: input.runId,
      fromSeatId: fromSeat.seatId,
      toSeatId: null,
      fromHandle,
      toHandle: 'worker-start',
      attemptedAction: 'worker_start',
      expectedRoute,
      reason: `Manager seat ${fromSeatDef ? formatSeatLabel(fromSeatDef) : fromSeat.seatId} must start a declared subordinate seat task with --task instead of untracked worker work.`
    })
  }
  const targetBinding = db
    .listSeatBindings(input.runId)
    .find((b) => b.taskId === input.targetTaskId)
  if (!targetBinding || !subordinateIds.includes(targetBinding.seatId)) {
    const targetDef = targetBinding ? seatById.get(targetBinding.seatId) : undefined
    recordAndThrowHierarchyRefusal(db, {
      runId: input.runId,
      fromSeatId: fromSeat.seatId,
      toSeatId: targetBinding?.seatId ?? null,
      fromHandle,
      toHandle: input.targetTaskId,
      attemptedAction: 'worker_start',
      expectedRoute,
      reason: `Seat ${fromSeatDef ? formatSeatLabel(fromSeatDef) : fromSeat.seatId} cannot start non-subordinate ${targetBinding ? `seat ${targetDef ? formatSeatLabel(targetDef) : targetBinding.seatId}` : `task ${input.targetTaskId}`}.`
    })
  }
}
