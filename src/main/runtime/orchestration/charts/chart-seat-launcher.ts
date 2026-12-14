import { parseOrcaSessionAddress } from '../../../../shared/agent-session/identity/orca-session-address'
import type { ChartSetupSeatReceipt } from '../../../../shared/orchestration/charts/chart-live-types'
import type {
  ChartSeat,
  OrchestrationChartBlueprint
} from '../../../../shared/orchestration/charts/chart-schema'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { WorkerStartContext } from '../../rpc/methods/orchestration/worker/worker-start-method'
import { startWorker } from '../../rpc/methods/orchestration/worker/worker-start-method'
import type {
  ChartRunWorkerLaunch,
  WorkerStartInput
} from '../../rpc/methods/orchestration/worker/start/worker-start-input'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { RunRow } from '../db/orchestration-records'
import { keepPaneOpen } from '../db/worker-terminal/worker-bound-terminals'

export type ChartSeatWorkerLauncher = (args: {
  params: WorkerStartInput
  ctx: WorkerStartContext
  chartRunLaunch: ChartRunWorkerLaunch
}) => Promise<unknown>

const defaultSeatLauncher: ChartSeatWorkerLauncher = async ({ params, ctx, chartRunLaunch }) =>
  startWorker(params, { ...ctx, chartRunLaunch })

export function buildSeatTaskSpec(
  blueprint: OrchestrationChartBlueprint,
  seat: ChartSeat,
  objective: string,
  handoffContext?: string
): string {
  const parts = [`Role: ${seat.role}`, `Objective: ${objective}`]
  if (seat.brief.trim()) {
    parts.push(`Instructions:\n${seat.brief.trim()}`)
  }
  if (handoffContext?.trim()) {
    parts.push(`Upstream Context:\n${handoffContext.trim()}`)
  }
  parts.push(`Chart: ${blueprint.name} (${blueprint.shape})`)
  return parts.join('\n\n')
}

export function seatTargetWorktree(seat: ChartSeat, defaultWorktreeId: string): string {
  if (seat.hostEnvironmentId) {
    if (seat.workspaceMode === 'existing' || seat.workspaceMode === 'current') {
      return seat.existingWorkspaceId?.trim() || seat.workspaceMode
    }
    return seat.workspaceMode === 'new-top-level' ? 'new-top-level' : 'new-child'
  }
  switch (seat.workspaceMode) {
    case 'current':
      return `id:${defaultWorktreeId}`
    case 'existing':
      return seat.existingWorkspaceId?.trim() || `id:${defaultWorktreeId}`
    case 'new-child':
      return 'new-child'
    case 'new-top-level':
      return 'new-top-level'
  }
}

function asUnknownRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object') {
    return undefined
  }
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value)) {
    out[k] = v
  }
  return out
}

function readLaunchedSeatDetails(
  db: OrchestrationDb,
  receipt: unknown
): {
  failedError?: string
  unconfirmedError?: string
  dispatchId?: string
  agentHandle?: string
  orcaSessionId?: string
} {
  const rec = asUnknownRecord(receipt)
  const state = typeof rec?.state === 'string' ? rec.state : undefined
  const workerOutcome = typeof rec?.workerOutcome === 'string' ? rec.workerOutcome : undefined
  const dispatchId = typeof rec?.dispatchId === 'string' ? rec.dispatchId : undefined
  const dispatch = dispatchId ? db.getDispatchContextById(dispatchId) : undefined
  const agentHandle =
    dispatch?.assignee_handle ??
    (dispatch?.assignee_orca_session_id
      ? `orca_session_id:${dispatch.assignee_orca_session_id}`
      : undefined)
  const orcaSessionId =
    dispatch?.assignee_orca_session_id ??
    (agentHandle ? (parseOrcaSessionAddress(agentHandle) ?? undefined) : undefined)
  if (state === 'failed' || workerOutcome === 'failed') {
    const error =
      typeof rec?.lastError === 'string' ? rec.lastError : 'Worker failed during seat launch.'
    return { failedError: error, dispatchId, agentHandle, orcaSessionId }
  }
  if (
    state === 'start_unknown' ||
    state === 'outcome_unknown' ||
    workerOutcome === 'outcome_unknown'
  ) {
    return {
      unconfirmedError:
        typeof rec?.lastError === 'string'
          ? rec.lastError
          : 'Worker start outcome was not confirmed.',
      dispatchId,
      agentHandle,
      orcaSessionId
    }
  }
  return { dispatchId, agentHandle, orcaSessionId }
}

export async function launchSeatWorker(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  run: RunRow
  blueprint: OrchestrationChartBlueprint
  seat: ChartSeat
  taskId: string
  callerWorktreeId: string
  ctx: WorkerStartContext
  launcher?: ChartSeatWorkerLauncher
  specOverride?: string
}): Promise<ChartSetupSeatReceipt> {
  const { db, run, seat, taskId, callerWorktreeId } = args
  if (args.specOverride !== undefined) {
    db.db.prepare('UPDATE tasks SET spec = ? WHERE id = ?').run(args.specOverride, taskId)
  }
  const from = run.coordinator_handle ?? `chart_coord_${args.blueprint.slug}`
  const isRemoteCreate =
    Boolean(seat.hostEnvironmentId) &&
    (seat.workspaceMode === 'new-child' || seat.workspaceMode === 'new-top-level')
  const startParams: WorkerStartInput = {
    task: taskId,
    run: run.id,
    from,
    worktree: seatTargetWorktree(seat, callerWorktreeId),
    ...(isRemoteCreate && seat.remoteRepoId?.trim() ? { repo: seat.remoteRepoId.trim() } : {}),
    ...(seat.agentId !== 'auto' ? { agent: seat.agentId } : {}),
    ...(seat.model ? { model: seat.model } : {}),
    ...(seat.effort ? { effort: seat.effort } : {}),
    ...(seat.hostEnvironmentId ? { on: seat.hostEnvironmentId } : {})
  }
  const baseMutation = args.ctx.orchestrationMutation
  const seatCtx: WorkerStartContext = {
    ...args.ctx,
    orchestrationCaller: undefined,
    orchestrationMutation: baseMutation
      ? { ...baseMutation, requestId: `${baseMutation.requestId}:${seat.id}:${taskId}` }
      : undefined
  }
  try {
    const receipt = await (args.launcher ?? defaultSeatLauncher)({
      params: startParams,
      ctx: seatCtx,
      chartRunLaunch: { run, callerWorktreeId }
    })
    const details = readLaunchedSeatDetails(db, receipt)
    if (details.failedError) {
      db.upsertSeatBinding({
        runId: run.id,
        seatId: seat.id,
        taskId,
        dispatchId: details.dispatchId ?? null,
        agentHandle: details.agentHandle ?? null,
        orcaSessionId: details.orcaSessionId ?? null,
        status: 'failed'
      })
      return {
        seatId: seat.id,
        role: seat.role,
        agentId: seat.agentId,
        status: 'failed',
        taskId,
        ...(details.dispatchId ? { dispatchId: details.dispatchId } : {}),
        error: details.failedError
      }
    }
    if (seat.keepOpen && details.dispatchId) {
      const dispatch = db.getDispatchContextById(details.dispatchId)
      if (dispatch?.assignee_pane_key) {
        keepPaneOpen(db, dispatch.assignee_pane_key)
      }
    }
    db.upsertSeatBinding({
      runId: run.id,
      seatId: seat.id,
      taskId,
      dispatchId: details.dispatchId ?? null,
      agentHandle: details.agentHandle ?? null,
      orcaSessionId: details.orcaSessionId ?? null,
      status: details.unconfirmedError ? 'starting' : 'running'
    })
    return {
      seatId: seat.id,
      role: seat.role,
      agentId: seat.agentId,
      status: details.unconfirmedError ? 'sent' : 'ready',
      taskId,
      ...(details.dispatchId ? { dispatchId: details.dispatchId } : {}),
      ...(details.unconfirmedError ? { error: details.unconfirmedError } : {})
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    db.upsertSeatBinding({
      runId: run.id,
      seatId: seat.id,
      taskId,
      status: 'failed'
    })
    return {
      seatId: seat.id,
      role: seat.role,
      agentId: seat.agentId,
      status: 'failed',
      taskId,
      error: message
    }
  }
}
