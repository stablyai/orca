import type { OrcaRuntimeService } from '../../orca-runtime'
import type { WorkerStartContext } from '../../rpc/methods/orchestration/worker/worker-start-method'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { ChartSeatWorkerLauncher } from './chart-seat-launcher'
import {
  launchPipelineTargetStage,
  onWorkerDonePipelineAdvance,
  resolveChartRunWorktreeId
} from './pipeline-stage-controller'

/**
 * Re-drives durable pipeline advances that crashed between worker_done settlement,
 * stage-state transition commit (`launch_status = 'pending'`), and downstream worker launch.
 */
export async function recoverPendingPipelineAdvances(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  recovery?: {
    triggerDispatchId?: string
    isCurrent?: () => boolean
    launcher?: ChartSeatWorkerLauncher
    ctx?: WorkerStartContext
  }
): Promise<void> {
  if (!db.hasAnyRunBlueprints() || (recovery?.isCurrent && !recovery.isCurrent())) {
    return
  }

  const options =
    recovery?.launcher || recovery?.ctx
      ? { launcher: recovery.launcher, ctx: recovery.ctx }
      : undefined

  // 1. Recover explicit stage transitions left in `launch_status = 'pending'`.
  for (const row of db.listUnlaunchedPipelineStageTransitions()) {
    if (recovery?.isCurrent && !recovery.isCurrent()) {
      return
    }
    const runBlueprint = db.getRunBlueprint(row.runId)
    const run = db.getRun(row.runId)
    if (!runBlueprint || !run || runBlueprint.stoppedAt || runBlueprint.shape !== 'pipeline') {
      continue
    }
    const edge = runBlueprint.blueprint.edges.find(
      (candidate) => candidate.id === row.edgeId && candidate.kind === 'handoff'
    )
    if (!edge) {
      continue
    }
    const requiredSources = runBlueprint.blueprint.edges
      .filter((candidate) => candidate.kind === 'handoff' && candidate.target === edge.target)
      .map((candidate) => candidate.source)
    const bindings = db.listSeatBindings(row.runId)
    const callerWorktreeId = resolveChartRunWorktreeId(db, runBlueprint, bindings)
    const triggerDispatch = db.getDispatchContextById(row.triggerDispatchId)
    const triggerSummary = triggerDispatch
      ? (db.getTask(triggerDispatch.task_id)?.result ?? '')
      : ''

    await launchPipelineTargetStage(
      runtime,
      db,
      {
        runBlueprint,
        run,
        edge,
        requiredSources,
        triggerDispatchId: row.triggerDispatchId,
        triggerSeatId: edge.source,
        triggerSummary,
        callerWorktreeId
      },
      options
    )
  }

  // 2. Recover active pipeline runs where worker_done settled a task before transition write.
  if (recovery?.triggerDispatchId) {
    const triggerDispatch = db.getDispatchContextById(recovery.triggerDispatchId)
    const triggerTask = triggerDispatch ? db.getTask(triggerDispatch.task_id) : undefined
    if (
      triggerDispatch &&
      triggerTask &&
      (triggerTask.status === 'completed' || triggerTask.status === 'failed')
    ) {
      await onWorkerDonePipelineAdvance(
        runtime,
        db,
        {
          runId: triggerDispatch.run_id,
          dispatchId: triggerDispatch.id,
          taskId: triggerDispatch.task_id,
          outcome: triggerTask.status === 'completed' ? 'succeeded' : 'failed',
          summary: triggerTask.result ?? ''
        },
        options
      )
      return
    }
  }

  for (const runSummary of db.listChartBackedRuns(100)) {
    if (recovery?.isCurrent && !recovery.isCurrent()) {
      return
    }
    if (runSummary.shape !== 'pipeline') {
      continue
    }
    const runBlueprint = db.getRunBlueprint(runSummary.runId)
    if (!runBlueprint || runBlueprint.stoppedAt || runBlueprint.shape !== 'pipeline') {
      continue
    }
    const seatById = new Map(runBlueprint.blueprint.seats.map((s) => [s.id, s]))
    const bindings = db.listSeatBindings(runSummary.runId)
    const bindingBySeatId = new Map(bindings.map((b) => [b.seatId, b]))
    for (const binding of bindings) {
      if (binding.status === 'done' && binding.dispatchId && binding.taskId) {
        if (seatById.get(binding.seatId)?.chainEndsHere === true) {
          continue
        }
        const needsAdvance = runBlueprint.blueprint.edges.some((edge) => {
          if (edge.kind !== 'handoff' || edge.source !== binding.seatId) {
            return false
          }
          if (bindingBySeatId.get(edge.target)?.status !== 'waiting') {
            return false
          }
          const requiredSources = runBlueprint.blueprint.edges
            .filter((candidate) => candidate.kind === 'handoff' && candidate.target === edge.target)
            .map((candidate) => candidate.source)
          const blockedByEnd = requiredSources.some(
            (sourceId) => seatById.get(sourceId)?.chainEndsHere === true
          )
          const allDone = requiredSources.every(
            (sourceId) => bindingBySeatId.get(sourceId)?.status === 'done'
          )
          return (
            !blockedByEnd &&
            allDone &&
            !db.getPipelineStageTransition(runSummary.runId, edge.id, binding.dispatchId!)
          )
        })
        if (needsAdvance) {
          const task = db.getTask(binding.taskId)
          await onWorkerDonePipelineAdvance(
            runtime,
            db,
            {
              runId: runSummary.runId,
              dispatchId: binding.dispatchId,
              taskId: binding.taskId,
              outcome: 'succeeded',
              summary: task?.result ?? ''
            },
            options
          )
        }
        continue
      }
      if (
        (binding.status !== 'running' && binding.status !== 'starting') ||
        !binding.taskId ||
        !binding.dispatchId
      ) {
        continue
      }
      const task = db.getTask(binding.taskId)
      if (!task || (task.status !== 'completed' && task.status !== 'failed')) {
        continue
      }
      await onWorkerDonePipelineAdvance(
        runtime,
        db,
        {
          runId: runSummary.runId,
          dispatchId: binding.dispatchId,
          taskId: task.id,
          outcome: task.status === 'completed' ? 'succeeded' : 'failed',
          summary: task.result ?? ''
        },
        options
      )
    }
  }
}
