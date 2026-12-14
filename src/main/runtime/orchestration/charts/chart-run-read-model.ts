import type {
  ChartRunSnapshot,
  ChartSeatLiveState
} from '../../../../shared/orchestration/charts/chart-live-types'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { readCrewApprovals } from '../crew/crew-query'
import type { OrchestrationDb } from '../db/orchestration-db'
import { exposeUtcTimestamp } from '../db/utc-timestamp'
import {
  buildChartEdgeLiveStates,
  buildSeatOpenTarget,
  computeSeatStatus,
  hasDeadOrVacantManagerAncestor
} from './chart-run-snapshot-builders'

export function buildChartRunSnapshot(
  _runtime: Pick<OrcaRuntimeService, 'getOrchestrationDb'> | OrcaRuntimeService,
  db: OrchestrationDb,
  runId: string,
  revision = 1,
  now = Date.now()
): ChartRunSnapshot | null {
  const runBlueprint = db.getRunBlueprint(runId)
  if (!runBlueprint) {
    return null
  }
  const { blueprint } = runBlueprint
  const run = db.getRun(runId)
  const bindings = db.listSeatBindings(runId)
  const bindingBySeatId = new Map(bindings.map((b) => [b.seatId, b]))

  const pendingGates = db.listGates({ status: 'pending' }).filter((g) => g.run_id === runId)
  const pendingGatesByTask = new Map<string, (typeof pendingGates)[number]>()
  for (const gate of pendingGates) {
    if (!pendingGatesByTask.has(gate.task_id)) {
      pendingGatesByTask.set(gate.task_id, gate)
    }
  }

  const mailboxes = [
    `run:${runId}`,
    ...bindings.map((b) => (b.dispatchId ? `dispatch:${b.dispatchId}` : '')).filter(Boolean)
  ]
  const approvalCounts = new Map<string, number>()
  for (const entry of readCrewApprovals(db, mailboxes)) {
    if (entry.approval.state === 'open') {
      const id = entry.approval.worker.dispatchId
      approvalCounts.set(id, (approvalCounts.get(id) ?? 0) + 1)
    }
  }

  const seatsWithoutOrphan: ChartSeatLiveState[] = blueprint.seats.map((seat) => {
    const binding = bindingBySeatId.get(seat.id)
    const task = binding?.taskId ? db.getTask(binding.taskId) : undefined
    const explicitTerminalBinding =
      Boolean(binding) &&
      binding!.dispatchId === null &&
      Boolean(binding!.agentHandle || binding!.orcaSessionId)
    const dispatch = binding?.dispatchId
      ? db.getDispatchContextById(binding.dispatchId)
      : task && !explicitTerminalBinding
        ? db.getDispatchContext(task.id)
        : undefined
    const worker = dispatch ? db.getWorkerDispatch(dispatch.id) : undefined
    const pendingGate = task ? pendingGatesByTask.get(task.id) : undefined
    const pendingApprovalsCount = dispatch ? (approvalCounts.get(dispatch.id) ?? 0) : 0
    const status = computeSeatStatus({
      binding,
      task,
      dispatch,
      worker,
      pendingGatesCount: pendingGate ? 1 : 0,
      pendingApprovalsCount
    })
    const openTarget = buildSeatOpenTarget(binding, dispatch, worker)
    return {
      seatId: seat.id,
      role: seat.role,
      agentId: seat.agentId,
      ...(seat.model ? { model: seat.model } : {}),
      status,
      ...(task ? { taskId: task.id } : binding?.taskId ? { taskId: binding.taskId } : {}),
      ...(dispatch
        ? { dispatchId: dispatch.id }
        : binding?.dispatchId
          ? { dispatchId: binding.dispatchId }
          : {}),
      ...(dispatch?.assignee_handle
        ? { agentHandle: dispatch.assignee_handle }
        : binding?.agentHandle
          ? { agentHandle: binding.agentHandle }
          : {}),
      ...(dispatch?.assignee_orca_session_id
        ? { orcaSessionId: dispatch.assignee_orca_session_id }
        : binding?.orcaSessionId
          ? { orcaSessionId: binding.orcaSessionId }
          : {}),
      ...(dispatch?.progress_note ? { progressNote: dispatch.progress_note } : {}),
      ...(dispatch?.progress_updated_at
        ? {
            progressUpdatedAt:
              exposeUtcTimestamp(dispatch.progress_updated_at) ?? dispatch.progress_updated_at
          }
        : {}),
      ...(openTarget ? { openTarget } : {}),
      pendingApprovalsCount,
      ...(pendingGate ? { pendingGateId: pendingGate.id } : {})
    }
  })

  const parentBySeatId = new Map<string, string>()
  if (blueprint.shape === 'hierarchy') {
    for (const edge of blueprint.edges) {
      if (edge.kind === 'manages') {
        parentBySeatId.set(edge.target, edge.source)
      }
    }
  }
  const statusBySeatId = new Map(seatsWithoutOrphan.map((s) => [s.seatId, s.status]))
  const seats: ChartSeatLiveState[] = seatsWithoutOrphan.map((seat) => ({
    ...seat,
    orphanedBranch:
      blueprint.shape === 'hierarchy' &&
      seat.status !== 'vacant' &&
      hasDeadOrVacantManagerAncestor(
        seat.seatId,
        parentBySeatId,
        statusBySeatId,
        blueprint.seats.length
      )
  }))

  const edges = buildChartEdgeLiveStates({ db, runId, blueprint, seats, now })
  const refusals = db.listChartRefusals(runId, 100)
  const latestSeatUpdated = bindings
    .map((b) => b.updatedAt)
    .sort()
    .at(-1)
  return {
    revision,
    runId,
    objective: run?.objective ?? blueprint.name,
    blueprint,
    seats,
    edges,
    refusals,
    createdAt:
      exposeUtcTimestamp(run?.created_at ?? runBlueprint.createdAt) ?? runBlueprint.createdAt,
    updatedAt:
      exposeUtcTimestamp(latestSeatUpdated ?? run?.updated_at ?? runBlueprint.createdAt) ??
      runBlueprint.createdAt
  }
}
