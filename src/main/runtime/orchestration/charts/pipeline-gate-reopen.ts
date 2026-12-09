import type { ChartSetupSeatReceipt } from '../../../../shared/orchestration/charts/chart-live-types'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { WorkerStartContext } from '../../rpc/methods/orchestration/worker/worker-start-method'
import type { OrchestrationDb } from '../db/orchestration-db'
import { remoteHoldOnTask } from '../db/remote-owned/remote-placements'
import { OrchestrationError } from '../orchestration-error'
import {
  buildSeatTaskSpec,
  launchSeatWorker,
  type ChartSeatWorkerLauncher
} from './chart-seat-launcher'
import { resolveChartRunWorktreeId } from './pipeline-stage-controller'

/**
 * Throws if an active remote paired-server worker still owns `taskId` so gate
 * reopen/escalation never mutates local dispatches under a live remote hold.
 */
export function assertNoActiveRemoteTaskHold(db: OrchestrationDb, taskId: string): void {
  const hold = remoteHoldOnTask(db, taskId)
  if (hold) {
    throw new OrchestrationError(
      'task_not_startable',
      `Task ${taskId} has an active remote worker hold on paired server; stop or wait for it before rejecting the gate.`
    )
  }
}

/**
 * Reopens the upstream task with rejection feedback and puts the downstream seat
 * back into waiting state before launching the next upstream attempt.
 */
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
}): Promise<ChartSetupSeatReceipt | undefined> {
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

  assertNoActiveRemoteTaskHold(db, args.downstreamTaskId)
  assertNoActiveRemoteTaskHold(db, upstreamBinding.taskId)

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
