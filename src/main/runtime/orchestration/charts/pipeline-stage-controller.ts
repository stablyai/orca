import type { ChartEdge, ChartSeat } from '../../../../shared/orchestration/charts/chart-schema'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { WorkerStartContext } from '../../rpc/methods/orchestration/worker/worker-start-method'
import type { RunBlueprintRecord, SeatBindingRecord } from '../db/charts/chart-store-types'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { DispatchContextRow, MessageRow, RunRow } from '../db/orchestration-records'
import type { ImportedRemoteAttemptSettlement } from '../db/remote-owned/remote-owned-import'
import { OrchestrationError } from '../orchestration-error'
import {
  buildSeatTaskSpec,
  launchSeatWorker,
  type ChartSeatWorkerLauncher
} from './chart-seat-launcher'
import { notifyChartRunChanged } from './chart-run-events'

export function resolveChartRunWorktreeId(
  db: OrchestrationDb,
  runBlueprint: Pick<RunBlueprintRecord, 'blueprint' | 'launchWorktreeId'>,
  bindings: readonly SeatBindingRecord[]
): string {
  const launchWorktreeId = runBlueprint.launchWorktreeId?.trim()
  if (launchWorktreeId) {
    return launchWorktreeId
  }
  const currentSeatIds = new Set(
    runBlueprint.blueprint.seats
      .filter((seat) => seat.workspaceMode === 'current')
      .map((seat) => seat.id)
  )
  for (const binding of bindings) {
    if (!currentSeatIds.has(binding.seatId) || !binding.dispatchId) {
      continue
    }
    const worker = db.getWorkerDispatch(binding.dispatchId)
    if (worker?.worktree_id) {
      return worker.worktree_id
    }
  }
  throw new OrchestrationError(
    'not_found',
    'Cannot resolve launch worktree for chart run; specify a worktree explicitly.'
  )
}

export function buildPipelineHandoffContext(
  seatById: ReadonlyMap<string, ChartSeat>,
  incomingSourceIds: readonly string[],
  triggerSeatId: string,
  triggerSummary: string,
  db: OrchestrationDb,
  bindingsBySeatId: ReadonlyMap<string, SeatBindingRecord>
): string {
  const sections: string[] = []
  for (const sourceId of incomingSourceIds) {
    const sourceSeat = seatById.get(sourceId)
    const roleLabel = sourceSeat ? `${sourceSeat.role} [${sourceSeat.id}]` : sourceId
    if (sourceId === triggerSeatId && triggerSummary.trim()) {
      sections.push(`From ${roleLabel}:\n${triggerSummary.trim()}`)
      continue
    }
    const taskId = bindingsBySeatId.get(sourceId)?.taskId
    const taskResult = taskId ? db.getTask(taskId)?.result?.trim() : undefined
    if (taskResult) {
      sections.push(`From ${roleLabel}:\n${taskResult}`)
    }
  }
  return sections.join('\n\n')
}

export async function launchPipelineTargetStage(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  args: {
    runBlueprint: RunBlueprintRecord
    run: RunRow
    edge: ChartEdge
    requiredSources: readonly string[]
    triggerDispatchId: string
    triggerSeatId: string
    triggerSummary: string
    callerWorktreeId: string
  },
  options?: { launcher?: ChartSeatWorkerLauncher; ctx?: WorkerStartContext }
): Promise<void> {
  const { runBlueprint, run, edge } = args
  if (runBlueprint.stoppedAt || runBlueprint.shape !== 'pipeline') {
    return
  }
  const seatById = new Map(runBlueprint.blueprint.seats.map((s) => [s.id, s]))
  if (args.requiredSources.some((sourceId) => seatById.get(sourceId)?.chainEndsHere === true)) {
    return
  }
  const bindings = db.listSeatBindings(run.id)
  const bindingBySeatId = new Map(bindings.map((b) => [b.seatId, b]))
  const targetSeat = seatById.get(edge.target)
  const targetBinding = bindingBySeatId.get(edge.target)
  if (!targetSeat || !targetBinding?.taskId) {
    return
  }
  if (targetBinding.status !== 'waiting') {
    db.updatePipelineStageLaunchState(run.id, edge.id, args.triggerDispatchId, {
      launchStatus: 'launched',
      launchError: null
    })
    return
  }
  const targetTask = db.getTask(targetBinding.taskId)
  if (targetTask && targetTask.status !== 'ready') {
    db.updateTaskStatus(targetTask.id, 'ready')
  }
  const handoffContext = buildPipelineHandoffContext(
    seatById,
    args.requiredSources,
    args.triggerSeatId,
    args.triggerSummary,
    db,
    bindingBySeatId
  )
  const specOverride = buildSeatTaskSpec(
    runBlueprint.blueprint,
    targetSeat,
    run.objective,
    handoffContext
  )
  const receipt = await launchSeatWorker({
    runtime,
    db,
    run,
    blueprint: runBlueprint.blueprint,
    seat: targetSeat,
    taskId: targetBinding.taskId,
    callerWorktreeId: args.callerWorktreeId,
    ctx: options?.ctx ?? { runtime },
    launcher: options?.launcher,
    specOverride
  })
  db.updatePipelineStageLaunchState(run.id, edge.id, args.triggerDispatchId, {
    launchStatus: receipt.status === 'failed' ? 'failed' : 'launched',
    launchError: receipt.error ?? null
  })
  notifyChartRunChanged(db, run.id)
}

export async function onWorkerDonePipelineAdvance(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  input: {
    runId: string
    dispatchId: string
    taskId: string
    outcome: 'succeeded' | 'failed'
    summary: string
  },
  options?: { launcher?: ChartSeatWorkerLauncher; ctx?: WorkerStartContext }
): Promise<void> {
  if (!db.hasAnyRunBlueprints()) {
    return
  }
  const runBlueprint = db.getRunBlueprint(input.runId)
  if (!runBlueprint || runBlueprint.stoppedAt) {
    return
  }

  const initialBindings = db.listSeatBindings(input.runId)
  const upstreamBinding =
    db.findSeatByIdentity(input.runId, { dispatchId: input.dispatchId }) ??
    initialBindings.find((binding) => binding.taskId === input.taskId)
  if (!upstreamBinding) {
    return
  }

  db.upsertSeatBinding({
    runId: input.runId,
    seatId: upstreamBinding.seatId,
    taskId: upstreamBinding.taskId,
    dispatchId: input.dispatchId,
    agentHandle: upstreamBinding.agentHandle,
    orcaSessionId: upstreamBinding.orcaSessionId,
    status: input.outcome === 'succeeded' ? 'done' : 'failed'
  })
  notifyChartRunChanged(db, input.runId)

  if (input.outcome !== 'succeeded' || runBlueprint.shape !== 'pipeline') {
    return
  }
  const { blueprint } = runBlueprint
  const seatById = new Map(blueprint.seats.map((s) => [s.id, s]))
  const upstreamSeatDef = seatById.get(upstreamBinding.seatId)
  if (!upstreamSeatDef || upstreamSeatDef.chainEndsHere === true) {
    return
  }

  const run: RunRow | undefined = db.getRun(input.runId)
  if (!run) {
    return
  }

  const bindings = db.listSeatBindings(input.runId)
  const bindingBySeatId = new Map(bindings.map((b) => [b.seatId, b]))
  const callerWorktreeId = resolveChartRunWorktreeId(db, runBlueprint, bindings)
  const outgoingEdges = blueprint.edges.filter(
    (edge) => edge.kind === 'handoff' && edge.source === upstreamBinding.seatId
  )

  for (const edge of outgoingEdges) {
    const requiredSources = blueprint.edges
      .filter((candidate) => candidate.kind === 'handoff' && candidate.target === edge.target)
      .map((candidate) => candidate.source)
    if (requiredSources.some((sourceId) => seatById.get(sourceId)?.chainEndsHere === true)) {
      continue
    }
    const allUpstreamDone = requiredSources.every(
      (sourceId) => bindingBySeatId.get(sourceId)?.status === 'done'
    )
    if (!allUpstreamDone) {
      continue
    }

    const targetSeat = seatById.get(edge.target)
    const targetBinding = bindingBySeatId.get(edge.target)
    if (!targetSeat || !targetBinding?.taskId) {
      continue
    }

    const transition = db.recordPipelineStageTransition({
      runId: input.runId,
      edgeId: edge.id,
      triggerDispatchId: input.dispatchId,
      decision: 'advanced',
      launchStatus: 'pending'
    })
    if (!transition.inserted && transition.record.launchStatus !== 'pending') {
      continue
    }

    await launchPipelineTargetStage(
      runtime,
      db,
      {
        runBlueprint,
        run,
        edge,
        requiredSources,
        triggerDispatchId: input.dispatchId,
        triggerSeatId: upstreamBinding.seatId,
        triggerSummary: input.summary,
        callerWorktreeId
      },
      options
    )
  }
}

export function notifySettledRemoteWorker(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  settlement: ImportedRemoteAttemptSettlement
): void {
  if (!db.hasAnyRunBlueprints()) {
    return
  }
  void onWorkerDonePipelineAdvance(runtime, db, settlement).catch(() => undefined)
}

export function postCommitWorkerDoneNudge(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  msg: Pick<MessageRow, 'to_handle' | 'type' | 'body'>,
  dispatch: DispatchContextRow | undefined,
  reconciledAction: string
): () => void {
  return () => {
    runtime.notifyMessageArrived(msg.to_handle, msg.type)
    if (
      msg.type === 'worker_done' &&
      dispatch &&
      db.hasAnyRunBlueprints() &&
      (reconciledAction === 'completed' || reconciledAction === 'failed')
    ) {
      void onWorkerDonePipelineAdvance(runtime, db, {
        runId: dispatch.run_id,
        dispatchId: dispatch.id,
        taskId: dispatch.task_id,
        outcome: reconciledAction === 'completed' ? 'succeeded' : 'failed',
        summary: msg.body
      }).catch(() => undefined)
    }
  }
}
