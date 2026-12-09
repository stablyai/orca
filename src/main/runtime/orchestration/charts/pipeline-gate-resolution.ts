import type { ChartSetupSeatReceipt } from '../../../../shared/orchestration/charts/chart-live-types'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { WorkerStartContext } from '../../rpc/methods/orchestration/worker/worker-start-method'
import type { PipelineStageStateRecord } from '../db/charts/chart-store-types'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { DecisionGateRow } from '../db/orchestration-records'
import {
  buildSeatTaskSpec,
  launchSeatWorker,
  type ChartSeatWorkerLauncher
} from './chart-seat-launcher'
import { notifyChartRunChanged } from './chart-run-events'
import { reopenAndRelaunchUpstream } from './pipeline-gate-reopen'
import { buildPipelineHandoffContext, resolveChartRunWorktreeId } from './pipeline-stage-controller'

export const CHART_GATE_OPTIONS = [
  'Accept and continue',
  'Retry upstream once more',
  'Stop pipeline'
] as const

async function relaunchDownstreamWithGateOverride(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  runBlueprint: NonNullable<ReturnType<OrchestrationDb['getRunBlueprint']>>
  gate: DecisionGateRow
  sourceSeatId: string
  targetSeatId: string
  resolution: string
  options?: { launcher?: ChartSeatWorkerLauncher; ctx?: WorkerStartContext }
}): Promise<ChartSetupSeatReceipt | undefined> {
  const { runtime, db, runBlueprint, gate, sourceSeatId, targetSeatId, resolution, options } = args
  const run = db.getRun(runBlueprint.runId)
  const seatById = new Map(runBlueprint.blueprint.seats.map((s) => [s.id, s]))
  const downstreamSeatDef = seatById.get(targetSeatId)
  if (!run || !downstreamSeatDef) {
    return undefined
  }
  db.completeActiveDispatchesForTask(gate.task_id)
  const task = db.getTask(gate.task_id)
  if (task && task.status !== 'ready') {
    db.updateTaskStatus(task.id, 'ready')
  }
  const bindings = db.listSeatBindings(runBlueprint.runId)
  const bindingBySeatId = new Map(bindings.map((b) => [b.seatId, b]))
  const requiredSources = runBlueprint.blueprint.edges
    .filter((candidate) => candidate.kind === 'handoff' && candidate.target === targetSeatId)
    .map((candidate) => candidate.source)
  const baseHandoff = buildPipelineHandoffContext(
    seatById,
    requiredSources,
    sourceSeatId,
    '',
    db,
    bindingBySeatId
  )
  const overrideNote = `Quality gate override (${gate.id}): User resolved "${resolution}". Accept upstream work without rejecting this quality gate again, complete your stage, and report worker_done.`
  const combinedContext = baseHandoff ? `${baseHandoff}\n\n${overrideNote}` : overrideNote
  const callerWorktreeId = resolveChartRunWorktreeId(db, runBlueprint, bindings)
  const specOverride = buildSeatTaskSpec(
    runBlueprint.blueprint,
    downstreamSeatDef,
    run.objective,
    combinedContext
  )
  return launchSeatWorker({
    runtime,
    db,
    run,
    blueprint: runBlueprint.blueprint,
    seat: downstreamSeatDef,
    taskId: gate.task_id,
    callerWorktreeId,
    ctx: options?.ctx ?? { runtime },
    launcher: options?.launcher,
    specOverride
  })
}

async function applyDeferredAcceptForTask(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  taskId: string,
  options?: { launcher?: ChartSeatWorkerLauncher; ctx?: WorkerStartContext }
): Promise<void> {
  if (db.listGates({ taskId, status: 'pending' }).length > 0) {
    return
  }
  const deferredRows = db.listDeferredAcceptStageTransitions(taskId)
  for (const row of deferredRows) {
    const runBlueprint = db.getRunBlueprint(row.runId)
    if (!runBlueprint || runBlueprint.stoppedAt) {
      continue
    }
    const edge = runBlueprint.blueprint.edges.find((e) => e.id === row.edgeId)
    const deferredGate = row.gateId ? db.getGate(row.gateId) : undefined
    if (!edge || !deferredGate) {
      continue
    }
    const receipt = await relaunchDownstreamWithGateOverride({
      runtime,
      db,
      runBlueprint,
      gate: deferredGate,
      sourceSeatId: edge.source,
      targetSeatId: edge.target,
      resolution: deferredGate.resolution ?? 'Accept and continue',
      options
    })
    db.updatePipelineStageLaunchState(row.runId, row.edgeId, row.triggerDispatchId, {
      launchStatus: receipt?.status === 'failed' ? 'failed' : 'launched',
      launchError: receipt?.error ?? null,
      deferredAction: null
    })
    notifyChartRunChanged(db, row.runId)
  }
}

function stopRemainingPipelineWork(
  db: OrchestrationDb,
  stageRow: PipelineStageStateRecord,
  gateTaskId: string
): void {
  const stopMessage = 'Pipeline stopped at quality gate.'
  db.stopChartRun(stageRow.runId, stopMessage)
  db.completeActiveDispatchesForTask(gateTaskId)
  db.updateTaskStatus(gateTaskId, 'failed', stopMessage)
  for (const binding of db.listSeatBindings(stageRow.runId)) {
    if (binding.taskId && binding.taskId !== gateTaskId) {
      const task = db.getTask(binding.taskId)
      if (task && task.status !== 'completed' && task.status !== 'failed') {
        db.completeActiveDispatchesForTask(task.id)
        db.updateTaskStatus(task.id, 'failed', stopMessage)
      }
    }
    if (binding.status !== 'done' && binding.status !== 'failed' && binding.status !== 'vacant') {
      db.upsertSeatBinding({
        runId: stageRow.runId,
        seatId: binding.seatId,
        taskId: binding.taskId,
        dispatchId: binding.dispatchId,
        agentHandle: binding.agentHandle,
        orcaSessionId: binding.orcaSessionId,
        status: 'vacant'
      })
    }
  }
  db.updatePipelineStageLaunchState(stageRow.runId, stageRow.edgeId, stageRow.triggerDispatchId, {
    launchStatus: 'launched',
    launchError: null,
    deferredAction: null
  })
}

export async function onChartDecisionGateResolved(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  gate: DecisionGateRow,
  options?: { launcher?: ChartSeatWorkerLauncher; ctx?: WorkerStartContext }
): Promise<void> {
  if (!db.hasAnyRunBlueprints()) {
    return
  }
  const stageRow = db.findPipelineStageTransitionByGateId(gate.id)
  if (!stageRow) {
    await applyDeferredAcceptForTask(runtime, db, gate.task_id, options)
    return
  }
  const runBlueprint = db.getRunBlueprint(stageRow.runId)
  if (!runBlueprint || runBlueprint.stoppedAt) {
    return
  }
  const edge = runBlueprint.blueprint.edges.find((e) => e.id === stageRow.edgeId)
  if (!edge) {
    return
  }
  const downstreamBinding = db.getSeatBinding(stageRow.runId, edge.target)
  const resolution = (gate.resolution ?? '').trim()

  if (resolution === 'Accept and continue') {
    const otherPendingGates = db.listGates({ taskId: gate.task_id, status: 'pending' })
    if (otherPendingGates.length > 0) {
      db.updatePipelineStageLaunchState(
        stageRow.runId,
        stageRow.edgeId,
        stageRow.triggerDispatchId,
        {
          launchStatus: 'pending',
          launchError: null,
          deferredAction: 'accept'
        }
      )
      notifyChartRunChanged(db, stageRow.runId)
      return
    }
    if (downstreamBinding) {
      const receipt = await relaunchDownstreamWithGateOverride({
        runtime,
        db,
        runBlueprint,
        gate,
        sourceSeatId: edge.source,
        targetSeatId: edge.target,
        resolution,
        options
      })
      db.updatePipelineStageLaunchState(
        stageRow.runId,
        stageRow.edgeId,
        stageRow.triggerDispatchId,
        {
          launchStatus: receipt?.status === 'failed' ? 'failed' : 'launched',
          launchError: receipt?.error ?? null,
          deferredAction: null
        }
      )
    }
  } else if (resolution === 'Retry upstream once more') {
    const receipt = await reopenAndRelaunchUpstream({
      runtime,
      db,
      runId: stageRow.runId,
      downstreamSeatId: edge.target,
      downstreamTaskId: gate.task_id,
      downstreamDispatchId: stageRow.triggerDispatchId,
      upstreamSeatId: edge.source,
      feedback: `User escalated decision gate (${gate.id}) resolved as "Retry upstream once more". Address prior quality feedback and re-submit.`,
      options
    })
    db.updatePipelineStageLaunchState(stageRow.runId, stageRow.edgeId, stageRow.triggerDispatchId, {
      launchStatus: receipt?.status === 'failed' ? 'failed' : 'launched',
      launchError: receipt?.error ?? null,
      deferredAction: null
    })
  } else if (resolution === 'Stop pipeline') {
    stopRemainingPipelineWork(db, stageRow, gate.task_id)
  } else {
    return
  }

  notifyChartRunChanged(db, stageRow.runId)
}
