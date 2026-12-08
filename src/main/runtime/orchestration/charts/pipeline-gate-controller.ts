import type { OrcaRuntimeService } from '../../orca-runtime'
import type { WorkerStartContext } from '../../rpc/methods/orchestration/worker/worker-start-method'
import { isDispatchAssignee } from '../db/dispatch-context/dispatch-lookup'
import type { OrchestrationDb } from '../db/orchestration-db'
import { OrchestrationError } from '../orchestration-error'
import {
  buildSeatTaskSpec,
  launchSeatWorker,
  type ChartSeatWorkerLauncher
} from './chart-seat-launcher'
import { notifyChartRunChanged } from './chart-run-events'
import { resolveChartRunWorktreeId } from './pipeline-stage-controller'

export type PipelineGateRejectResult =
  | { action: 'rejected'; edgeId: string; rejectCount: number; maxRejectRounds: number }
  | {
      action: 'escalated'
      edgeId: string
      rejectCount: number
      maxRejectRounds: number
      gateId: string
    }

export function reopenAndRelaunchUpstream(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  runId: string
  downstreamSeatId: string
  downstreamTaskId: string
  downstreamDispatchId: string
  upstreamSeatId: string
  feedback: string
  options?: { launcher?: ChartSeatWorkerLauncher; ctx?: WorkerStartContext }
}) {
  const { runtime, db, runId } = args
  const runBlueprint = db.getRunBlueprint(runId)
  const run = db.getRun(runId)
  if (!runBlueprint || !run) {
    return Promise.resolve(undefined)
  }
  const bindings = db.listSeatBindings(runId)
  const upstreamBinding = bindings.find((b) => b.seatId === args.upstreamSeatId)
  const downstreamBinding = bindings.find((b) => b.seatId === args.downstreamSeatId)
  const upstreamSeatDef = runBlueprint.blueprint.seats.find((s) => s.id === args.upstreamSeatId)
  if (!upstreamBinding?.taskId || !upstreamSeatDef) {
    return Promise.resolve(undefined)
  }

  db.completeDispatch(args.downstreamDispatchId)
  db.updateTaskStatus(args.downstreamTaskId, 'pending')
  db.upsertSeatBinding({
    runId,
    seatId: args.downstreamSeatId,
    taskId: args.downstreamTaskId,
    dispatchId: args.downstreamDispatchId,
    agentHandle: downstreamBinding?.agentHandle ?? null,
    orcaSessionId: downstreamBinding?.orcaSessionId ?? null,
    status: 'waiting'
  })

  db.completeActiveDispatchesForTask(upstreamBinding.taskId)
  db.updateTaskStatus(upstreamBinding.taskId, 'ready')

  const callerWorktreeId = resolveChartRunWorktreeId(db, runBlueprint, bindings)
  const specOverride = buildSeatTaskSpec(
    runBlueprint.blueprint,
    upstreamSeatDef,
    run.objective,
    args.feedback
  )
  return launchSeatWorker({
    runtime,
    db,
    run,
    blueprint: runBlueprint.blueprint,
    seat: upstreamSeatDef,
    taskId: upstreamBinding.taskId,
    callerWorktreeId,
    ctx: args.options?.ctx ?? { runtime },
    launcher: args.options?.launcher,
    specOverride
  })
}

export async function rejectPipelineStageHandoff(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  input: {
    dispatchId: string
    reason: string
    isPerson: boolean
    callerHandle?: string
    callerPaneKey?: string
    callerSessionId?: string
  },
  options?: { launcher?: ChartSeatWorkerLauncher; ctx?: WorkerStartContext }
): Promise<PipelineGateRejectResult> {
  const dispatch = db.getDispatchContextById(input.dispatchId)
  if (!dispatch) {
    throw new OrchestrationError(
      'dispatch_not_found',
      `Dispatch ${input.dispatchId} was not found.`
    )
  }
  const authorized =
    input.isPerson ||
    (input.callerHandle !== undefined &&
      isDispatchAssignee(dispatch, input.callerHandle, input.callerPaneKey)) ||
    (input.callerSessionId !== undefined &&
      dispatch.assignee_orca_session_id === input.callerSessionId)
  if (!authorized) {
    throw new OrchestrationError(
      'forbidden',
      'Only the assigned downstream worker or an Orca owner can reject this quality gate.'
    )
  }

  const runBlueprint = db.getRunBlueprint(dispatch.run_id)
  if (!runBlueprint || runBlueprint.shape !== 'pipeline') {
    throw new OrchestrationError(
      'invalid_params',
      `Dispatch ${input.dispatchId} does not belong to a pipeline chart run.`
    )
  }

  const bindings = db.listSeatBindings(dispatch.run_id)
  const downstreamBinding =
    db.findSeatByIdentity(dispatch.run_id, { dispatchId: dispatch.id }) ??
    bindings.find((b) => b.taskId === dispatch.task_id)
  if (!downstreamBinding) {
    throw new OrchestrationError('not_found', 'No chart seat binding found for this dispatch.')
  }

  const gatedEdge = runBlueprint.blueprint.edges.find(
    (edge) =>
      edge.kind === 'handoff' && edge.target === downstreamBinding.seatId && edge.gate?.enabled
  )
  if (!gatedEdge?.gate) {
    throw new OrchestrationError(
      'invalid_params',
      `Seat "${downstreamBinding.seatId}" has no enabled incoming quality gate to reject.`
    )
  }

  const maxRejectRounds = gatedEdge.gate.maxRejectRounds
  const priorRejects = db.getPipelineEdgeRejectCount(dispatch.run_id, gatedEdge.id)
  const upstreamSeatDef = runBlueprint.blueprint.seats.find((s) => s.id === gatedEdge.source)
  const downstreamSeatDef = runBlueprint.blueprint.seats.find((s) => s.id === gatedEdge.target)

  if (priorRejects < maxRejectRounds) {
    const nextRejectCount = priorRejects + 1
    const transition = db.recordPipelineStageTransition({
      runId: dispatch.run_id,
      edgeId: gatedEdge.id,
      triggerDispatchId: dispatch.id,
      decision: 'rejected',
      rejectCount: nextRejectCount
    })
    if (!transition.inserted) {
      return transition.record.decision === 'escalated' && transition.record.gateId
        ? {
            action: 'escalated',
            edgeId: gatedEdge.id,
            rejectCount: transition.record.rejectCount,
            maxRejectRounds,
            gateId: transition.record.gateId
          }
        : {
            action: 'rejected',
            edgeId: gatedEdge.id,
            rejectCount: transition.record.rejectCount,
            maxRejectRounds
          }
    }

    const fromLabel = downstreamSeatDef ? downstreamSeatDef.role : downstreamBinding.seatId
    const feedback = `Quality Gate Rejected (round ${nextRejectCount}/${maxRejectRounds}) by ${fromLabel}: ${input.reason}`
    await reopenAndRelaunchUpstream({
      runtime,
      db,
      runId: dispatch.run_id,
      downstreamSeatId: downstreamBinding.seatId,
      downstreamTaskId: dispatch.task_id,
      downstreamDispatchId: dispatch.id,
      upstreamSeatId: gatedEdge.source,
      feedback,
      options
    })
    notifyChartRunChanged(db, dispatch.run_id)
    return {
      action: 'rejected',
      edgeId: gatedEdge.id,
      rejectCount: nextRejectCount,
      maxRejectRounds
    }
  }

  const existingEscalation = db.findPipelineGateEscalation(dispatch.run_id, gatedEdge.id)
  const priorGate = existingEscalation?.gateId ? db.getGate(existingEscalation.gateId) : undefined
  const reusableGate = priorGate?.status === 'pending' ? priorGate : undefined
  const question = `Quality gate (${upstreamSeatDef?.role ?? gatedEdge.source} -> ${downstreamSeatDef?.role ?? gatedEdge.target}) exceeded ${maxRejectRounds} reject rounds. Latest reason: ${input.reason}`
  if (!reusableGate) {
    db.completeActiveDispatchesForTask(dispatch.task_id)
  }
  const gate =
    reusableGate ??
    db.createGate({
      taskId: dispatch.task_id,
      question,
      options: ['Accept and continue', 'Retry upstream once more', 'Stop pipeline']
    })

  const transition = db.recordPipelineStageTransition({
    runId: dispatch.run_id,
    edgeId: gatedEdge.id,
    triggerDispatchId: dispatch.id,
    decision: 'escalated',
    rejectCount: priorRejects,
    gateId: gate.id
  })
  db.upsertSeatBinding({
    runId: dispatch.run_id,
    seatId: downstreamBinding.seatId,
    taskId: dispatch.task_id,
    dispatchId: dispatch.id,
    agentHandle: downstreamBinding.agentHandle,
    orcaSessionId: downstreamBinding.orcaSessionId,
    status: 'needs_you'
  })
  notifyChartRunChanged(db, dispatch.run_id)
  return {
    action: 'escalated',
    edgeId: gatedEdge.id,
    rejectCount: transition.record.rejectCount,
    maxRejectRounds,
    gateId: transition.record.gateId ?? gate.id
  }
}
