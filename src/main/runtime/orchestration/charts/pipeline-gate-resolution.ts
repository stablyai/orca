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
import { reopenAndRelaunchUpstream } from './pipeline-gate-controller'
import { buildPipelineHandoffContext, resolveChartRunWorktreeId } from './pipeline-stage-controller'

function findTransitionByGateId(
  db: OrchestrationDb,
  gateId: string
): PipelineStageStateRecord | null {
  const raw = db.db
    .prepare(
      `SELECT run_id, edge_id, trigger_dispatch_id, decision, reject_count, gate_id, created_at
       FROM orchestration_pipeline_stage_state
       WHERE gate_id = ? LIMIT 1`
    )
    .get(gateId)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: column list matches expected row.
  const row = raw as
    | {
        run_id: string
        edge_id: string
        trigger_dispatch_id: string
        decision: PipelineStageStateRecord['decision']
        reject_count: number
        gate_id: string | null
        created_at: string
      }
    | undefined
  return row
    ? {
        runId: row.run_id,
        edgeId: row.edge_id,
        triggerDispatchId: row.trigger_dispatch_id,
        decision: row.decision,
        rejectCount: row.reject_count,
        gateId: row.gate_id,
        createdAt: row.created_at
      }
    : null
}

async function relaunchDownstreamWithGateOverride(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  runBlueprint: NonNullable<ReturnType<OrchestrationDb['getRunBlueprint']>>
  gate: DecisionGateRow
  sourceSeatId: string
  targetSeatId: string
  resolution: string
  options?: { launcher?: ChartSeatWorkerLauncher; ctx?: WorkerStartContext }
}): Promise<void> {
  const { runtime, db, runBlueprint, gate, sourceSeatId, targetSeatId, resolution, options } = args
  const run = db.getRun(runBlueprint.runId)
  const seatById = new Map(runBlueprint.blueprint.seats.map((s) => [s.id, s]))
  const downstreamSeatDef = seatById.get(targetSeatId)
  if (!run || !downstreamSeatDef) {
    return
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
  await launchSeatWorker({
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

export async function onChartDecisionGateResolved(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  gate: DecisionGateRow,
  options?: { launcher?: ChartSeatWorkerLauncher; ctx?: WorkerStartContext }
): Promise<void> {
  if (!db.hasAnyRunBlueprints()) {
    return
  }
  const stageRow = findTransitionByGateId(db, gate.id)
  if (!stageRow) {
    return
  }
  const runBlueprint = db.getRunBlueprint(stageRow.runId)
  if (!runBlueprint) {
    return
  }
  const edge = runBlueprint.blueprint.edges.find((e) => e.id === stageRow.edgeId)
  if (!edge) {
    return
  }
  const downstreamBinding = db.getSeatBinding(stageRow.runId, edge.target)
  const resolution = (gate.resolution ?? '').trim()

  if (resolution === 'Accept and continue') {
    if (downstreamBinding) {
      await relaunchDownstreamWithGateOverride({
        runtime,
        db,
        runBlueprint,
        gate,
        sourceSeatId: edge.source,
        targetSeatId: edge.target,
        resolution,
        options
      })
    }
  } else if (resolution === 'Retry upstream once more') {
    await reopenAndRelaunchUpstream({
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
  } else {
    db.completeActiveDispatchesForTask(gate.task_id)
    db.updateTaskStatus(gate.task_id, 'failed', 'Pipeline stopped at quality gate.')
    if (downstreamBinding) {
      db.upsertSeatBinding({
        runId: stageRow.runId,
        seatId: downstreamBinding.seatId,
        taskId: downstreamBinding.taskId,
        dispatchId: downstreamBinding.dispatchId,
        agentHandle: downstreamBinding.agentHandle,
        orcaSessionId: downstreamBinding.orcaSessionId,
        status: 'vacant'
      })
    }
  }

  notifyChartRunChanged(db, stageRow.runId)
}
