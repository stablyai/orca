import type { OrcaRuntimeService } from '../../orca-runtime'
import type { WorkerStartContext } from '../../rpc/methods/orchestration/worker/worker-start-method'
import { isDispatchAssignee } from '../db/dispatch-context/dispatch-lookup'
import type { OrchestrationDb } from '../db/orchestration-db'
import { OrchestrationError } from '../orchestration-error'
import type { ChartSeatWorkerLauncher } from './chart-seat-launcher'
import { notifyChartRunChanged } from './chart-run-events'
import { assertNoActiveRemoteTaskHold, reopenAndRelaunchUpstream } from './pipeline-gate-reopen'

export type PipelineGateRejectResult =
  | {
      action: 'rejected'
      edgeId: string
      rejectCount: number
      maxRejectRounds: number
      launchFailed?: boolean
      launchError?: string
    }
  | {
      action: 'escalated'
      edgeId: string
      rejectCount: number
      maxRejectRounds: number
      gateId: string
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
    recoverFailedLaunch?: boolean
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
  if (runBlueprint.stoppedAt) {
    throw new OrchestrationError(
      'invalid_state',
      `Pipeline run "${dispatch.run_id}" was stopped at a quality gate.`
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
  const upstreamSeatDef = runBlueprint.blueprint.seats.find((s) => s.id === gatedEdge.source)
  const downstreamSeatDef = runBlueprint.blueprint.seats.find((s) => s.id === gatedEdge.target)
  const fromLabel = downstreamSeatDef ? downstreamSeatDef.role : downstreamBinding.seatId

  // Replay or recover an existing rejection transition before checking round limits.
  const priorForDispatch = db.getPipelineStageTransition(dispatch.run_id, gatedEdge.id, dispatch.id)
  if (priorForDispatch) {
    if (priorForDispatch.decision === 'escalated' && priorForDispatch.gateId) {
      return {
        action: 'escalated',
        edgeId: gatedEdge.id,
        rejectCount: priorForDispatch.rejectCount,
        maxRejectRounds,
        gateId: priorForDispatch.gateId
      }
    }
    const upstreamSeatBinding = bindings.find((b) => b.seatId === gatedEdge.source)
    const shouldRecoverFailedLaunch =
      priorForDispatch.decision === 'rejected' &&
      priorForDispatch.launchStatus === 'failed' &&
      (input.recoverFailedLaunch === true ||
        (input.recoverFailedLaunch !== false && upstreamSeatBinding?.status === 'failed'))
    if (shouldRecoverFailedLaunch) {
      const feedback = `Quality Gate Rejected (round ${priorForDispatch.rejectCount}/${maxRejectRounds}) by ${fromLabel}: ${input.reason}`
      const receipt = await reopenAndRelaunchUpstream({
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
      const nextLaunchStatus = receipt?.status === 'failed' ? 'failed' : 'launched'
      db.updatePipelineStageLaunchState(dispatch.run_id, gatedEdge.id, dispatch.id, {
        launchStatus: nextLaunchStatus,
        launchError: receipt?.status === 'failed' ? (receipt.error ?? null) : null
      })
      notifyChartRunChanged(db, dispatch.run_id)
      return {
        action: 'rejected',
        edgeId: gatedEdge.id,
        rejectCount: priorForDispatch.rejectCount,
        maxRejectRounds,
        ...(receipt?.status === 'failed' ? { launchFailed: true, launchError: receipt.error } : {})
      }
    }
    return {
      action: 'rejected',
      edgeId: gatedEdge.id,
      rejectCount: priorForDispatch.rejectCount,
      maxRejectRounds,
      ...(priorForDispatch.launchStatus === 'failed'
        ? { launchFailed: true, launchError: priorForDispatch.launchError ?? undefined }
        : {})
    }
  }

  const priorRejects = db.getPipelineEdgeRejectCount(dispatch.run_id, gatedEdge.id)
  if (priorRejects < maxRejectRounds) {
    assertNoActiveRemoteTaskHold(db, dispatch.task_id)
    const upstreamBinding = bindings.find((b) => b.seatId === gatedEdge.source)
    if (upstreamBinding?.taskId) {
      assertNoActiveRemoteTaskHold(db, upstreamBinding.taskId)
    }
    const nextRejectCount = priorRejects + 1
    db.recordPipelineStageTransition({
      runId: dispatch.run_id,
      edgeId: gatedEdge.id,
      triggerDispatchId: dispatch.id,
      decision: 'rejected',
      rejectCount: nextRejectCount,
      launchStatus: 'pending'
    })
    const feedback = `Quality Gate Rejected (round ${nextRejectCount}/${maxRejectRounds}) by ${fromLabel}: ${input.reason}`
    const receipt = await reopenAndRelaunchUpstream({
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
    const launchFailed = receipt?.status === 'failed'
    db.updatePipelineStageLaunchState(dispatch.run_id, gatedEdge.id, dispatch.id, {
      launchStatus: launchFailed ? 'failed' : 'launched',
      launchError: launchFailed ? (receipt?.error ?? null) : null
    })
    notifyChartRunChanged(db, dispatch.run_id)
    return {
      action: 'rejected',
      edgeId: gatedEdge.id,
      rejectCount: nextRejectCount,
      maxRejectRounds,
      ...(launchFailed ? { launchFailed: true, launchError: receipt?.error } : {})
    }
  }

  assertNoActiveRemoteTaskHold(db, dispatch.task_id)
  const existingEscalation = db.findPipelineGateEscalation(dispatch.run_id, gatedEdge.id)
  const priorGate = existingEscalation?.gateId ? db.getGate(existingEscalation.gateId) : undefined
  const reusableGate = priorGate?.status === 'pending' ? priorGate : undefined
  const question = `Quality gate (${upstreamSeatDef?.role ?? gatedEdge.source} -> ${downstreamSeatDef?.role ?? gatedEdge.target}) exceeded ${maxRejectRounds} reject rounds. Latest reason: ${input.reason}`

  let persistedGateId = reusableGate?.id ?? ''
  let persistedRejectCount = priorRejects
  db.db.exec('SAVEPOINT escalate_pipeline_gate')
  try {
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
      gateId: gate.id,
      launchStatus: 'launched'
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
    persistedGateId = transition.record.gateId ?? gate.id
    persistedRejectCount = transition.record.rejectCount
    db.db.exec('RELEASE escalate_pipeline_gate')
  } catch (error) {
    try {
      db.db.exec('ROLLBACK TO escalate_pipeline_gate')
      db.db.exec('RELEASE escalate_pipeline_gate')
    } catch {
      // Preserve primary escalation error if rollback fails.
    }
    throw error
  }
  notifyChartRunChanged(db, dispatch.run_id)
  return {
    action: 'escalated',
    edgeId: gatedEdge.id,
    rejectCount: persistedRejectCount,
    maxRejectRounds,
    gateId: persistedGateId
  }
}
