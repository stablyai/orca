import type {
  ChartSeat,
  OrchestrationChartBlueprint
} from '../../../../shared/orchestration/charts/chart-schema'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { WorkerStartContext } from '../../rpc/methods/orchestration/worker/worker-start-method'
import type { SeatBindingRecord } from '../db/charts/chart-store-types'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { DispatchContextRow, MessageRow, RunRow } from '../db/orchestration-records'
import {
  buildSeatTaskSpec,
  launchSeatWorker,
  type ChartSeatWorkerLauncher
} from './chart-seat-launcher'
import { notifyChartRunChanged } from './chart-run-events'

export function resolveChartRunWorktreeId(
  db: OrchestrationDb,
  blueprint: OrchestrationChartBlueprint,
  bindings: readonly SeatBindingRecord[],
  preferredDispatchId?: string
): string {
  const candidates = [
    preferredDispatchId,
    ...bindings.map((b) => b.dispatchId ?? undefined)
  ].filter((id): id is string => Boolean(id))

  for (const dispatchId of candidates) {
    const worker = db.getWorkerDispatch(dispatchId)
    if (worker?.worktree_id) {
      return worker.worktree_id
    }
  }
  return blueprint.projectId ?? 'current'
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
  if (!runBlueprint) {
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
  const callerWorktreeId = resolveChartRunWorktreeId(db, blueprint, bindings, input.dispatchId)
  const outgoingEdges = blueprint.edges.filter(
    (edge) => edge.kind === 'handoff' && edge.source === upstreamBinding.seatId
  )

  for (const edge of outgoingEdges) {
    const requiredSources = blueprint.edges
      .filter((candidate) => candidate.kind === 'handoff' && candidate.target === edge.target)
      .map((candidate) => candidate.source)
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
      decision: 'advanced'
    })
    if (!transition.inserted) {
      continue
    }

    const targetTask = db.getTask(targetBinding.taskId)
    if (targetTask && targetTask.status !== 'ready') {
      db.updateTaskStatus(targetTask.id, 'ready')
    }

    const handoffContext = buildPipelineHandoffContext(
      seatById,
      requiredSources,
      upstreamBinding.seatId,
      input.summary,
      db,
      bindingBySeatId
    )
    const specOverride = buildSeatTaskSpec(blueprint, targetSeat, run.objective, handoffContext)
    await launchSeatWorker({
      runtime,
      db,
      run,
      blueprint,
      seat: targetSeat,
      taskId: targetBinding.taskId,
      callerWorktreeId,
      ctx: options?.ctx ?? { runtime },
      launcher: options?.launcher,
      specOverride
    })
    notifyChartRunChanged(db, input.runId)
  }
}

export function onRemoteWorkerDoneItemImported(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  payload: string
): void {
  if (!db.hasAnyRunBlueprints()) {
    return
  }
  try {
    const parsed: unknown = JSON.parse(payload)
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !('homeRunId' in parsed) ||
      !('dispatchId' in parsed) ||
      !('taskId' in parsed) ||
      typeof parsed.homeRunId !== 'string' ||
      typeof parsed.dispatchId !== 'string' ||
      typeof parsed.taskId !== 'string'
    ) {
      return
    }
    const rawMessage = 'message' in parsed ? parsed.message : undefined
    const body =
      rawMessage &&
      typeof rawMessage === 'object' &&
      'body' in rawMessage &&
      typeof rawMessage.body === 'string'
        ? rawMessage.body
        : ''
    void onWorkerDonePipelineAdvance(runtime, db, {
      runId: parsed.homeRunId,
      dispatchId: parsed.dispatchId,
      taskId: parsed.taskId,
      outcome: 'succeeded',
      summary: body
    }).catch(() => undefined)
  } catch {
    // Ignore non-JSON relay payloads; remote-owned parser already validated structure.
  }
}

export function notifyImportedRemoteWorkerMail<T extends { to: string; type: string } | undefined>(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  payload: string,
  imported: T
): T {
  if (imported?.type === 'worker_done') {
    onRemoteWorkerDoneItemImported(runtime, db, payload)
  }
  return imported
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
