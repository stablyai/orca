import { parseOrcaSessionAddress } from '../../../../shared/agent-session/identity/orca-session-address'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import type {
  ChartEdge,
  ChartSeat,
  ChartSeatAgent,
  OrchestrationChartBlueprint
} from '../../../../shared/orchestration/charts/chart-schema'
import type { WorkerStartContext } from '../../rpc/methods/orchestration/worker/worker-start-method'
import type { OrchestrationDb } from '../db/orchestration-db'
import { OrchestrationError } from '../orchestration-error'
import { launchSeatWorker } from './chart-compiler'
import { validateRemoteChartSeat } from './chart-remote-launch-validation'
import { notifyChartRunChanged } from './chart-run-events'
import { resolveLiveSeatStatus } from './chart-run-snapshot-builders'
import { resolveChartRunWorktreeId } from './pipeline-stage-controller'

function parseOptionalSeatAgent(agentId: string | undefined): ChartSeatAgent | undefined {
  if (agentId === undefined) {
    return undefined
  }
  if (agentId === 'auto' || isTuiAgent(agentId)) {
    return agentId
  }
  throw new OrchestrationError('invalid_params', `Unknown agent id "${agentId}".`)
}

export async function rebindChartSeat(
  params: {
    runId: string
    seatId: string
    agentId?: string
    model?: string
    effort?: string
    worktree?: string
    terminal?: string
  },
  ctx: WorkerStartContext
) {
  const { runtime } = ctx
  const db = runtime.getOrchestrationDb()
  const run = db.getRun(params.runId)
  const runBlueprint = db.getRunBlueprint(params.runId)
  if (!run || !runBlueprint) {
    throw new OrchestrationError('not_found', `Chart run "${params.runId}" not found.`)
  }
  const seatIndex = runBlueprint.blueprint.seats.findIndex((s) => s.id === params.seatId)
  if (seatIndex === -1) {
    throw new OrchestrationError('not_found', `Seat "${params.seatId}" not found in run.`)
  }
  const seat = runBlueprint.blueprint.seats[seatIndex]!
  const nextAgentId = parseOptionalSeatAgent(params.agentId)
  const updatedSeat: ChartSeat = {
    ...seat,
    ...(nextAgentId !== undefined ? { agentId: nextAgentId } : {}),
    ...(params.model?.trim() ? { model: params.model.trim() } : {}),
    ...(params.effort?.trim() ? { effort: params.effort.trim() } : {})
  }
  validateRemoteChartSeat(updatedSeat)
  const updatedBlueprint: OrchestrationChartBlueprint = {
    ...runBlueprint.blueprint,
    seats: runBlueprint.blueprint.seats.map((entry, idx) =>
      idx === seatIndex ? updatedSeat : entry
    ),
    updatedAt: new Date().toISOString()
  }

  const existingBinding = db.getSeatBinding(params.runId, params.seatId)
  if (params.terminal?.trim()) {
    const handle = params.terminal.trim()
    const sessionId = parseOrcaSessionAddress(handle)
    const activeDispatch =
      db.getActiveDispatchForIdentity(handle) ??
      (sessionId ? db.getActiveDispatchForIdentity(`orca_session_id:${sessionId}`) : undefined)
    db.updateRunBlueprintSnapshot(params.runId, updatedBlueprint)
    db.upsertSeatBinding({
      runId: params.runId,
      seatId: params.seatId,
      taskId: existingBinding?.taskId ?? null,
      dispatchId:
        activeDispatch && activeDispatch.run_id === params.runId ? activeDispatch.id : null,
      agentHandle: handle,
      orcaSessionId: sessionId,
      status: 'running'
    })
    for (const edge of updatedBlueprint.edges) {
      if (edge.source !== params.seatId && edge.target !== params.seatId) {
        continue
      }
      db.clearFailedPipelineStageLaunches(params.runId, edge.id)
    }
    notifyChartRunChanged(db, params.runId)
    return { rebound: true, mode: 'terminal' as const, seatId: params.seatId }
  }

  const taskId = existingBinding?.taskId
  if (!taskId) {
    throw new OrchestrationError('not_found', `Seat "${params.seatId}" has no bound task.`)
  }

  const bindings = db.listSeatBindings(params.runId)
  const callerWorktreeId = params.worktree?.trim()
    ? (await runtime.showTerminalWorkspaceLaunchScope(params.worktree.trim())).id
    : resolveChartRunWorktreeId(db, runBlueprint, bindings)

  const latestBinding = db.getSeatBinding(params.runId, params.seatId)
  if (
    latestBinding?.taskId !== existingBinding?.taskId ||
    latestBinding?.dispatchId !== existingBinding?.dispatchId
  ) {
    throw new OrchestrationError(
      'conflict',
      `Seat "${params.seatId}" changed while validating the replacement worktree.`
    )
  }

  db.updateRunBlueprintSnapshot(params.runId, updatedBlueprint)
  db.completeActiveDispatchesForTask(taskId)
  db.updateTaskStatus(taskId, 'ready')

  const receipt = await launchSeatWorker({
    runtime,
    db,
    run,
    blueprint: updatedBlueprint,
    seat: updatedSeat,
    taskId,
    callerWorktreeId,
    ctx
  })
  notifyChartRunChanged(db, params.runId)
  if (receipt.status !== 'failed') {
    for (const edge of updatedBlueprint.edges) {
      if (edge.source !== params.seatId && edge.target !== params.seatId) {
        continue
      }
      db.clearFailedPipelineStageLaunches(params.runId, edge.id)
    }
  }
  return {
    rebound: receipt.status !== 'failed',
    mode: 'spawn' as const,
    seatId: params.seatId,
    receipt
  }
}

export function promoteChartSeat(db: OrchestrationDb, params: { runId: string; seatId: string }) {
  const runBlueprint = db.getRunBlueprint(params.runId)
  if (!runBlueprint || runBlueprint.shape !== 'hierarchy') {
    throw new OrchestrationError('not_found', `Hierarchy chart run "${params.runId}" not found.`)
  }
  const { blueprint } = runBlueprint
  const seat = blueprint.seats.find((s) => s.id === params.seatId)
  if (!seat) {
    throw new OrchestrationError('not_found', `Seat "${params.seatId}" not found in run.`)
  }
  const managerEdge = blueprint.edges.find(
    (e) => e.kind === 'manages' && e.target === params.seatId
  )
  if (!managerEdge) {
    throw new OrchestrationError(
      'invalid_params',
      `Seat "${params.seatId}" is already a top-level seat.`
    )
  }
  const oldManagerId = managerEdge.source
  const inheritedSubordinates = blueprint.edges.filter(
    (e) => e.kind === 'manages' && e.source === oldManagerId && e.target !== params.seatId
  )
  if (inheritedSubordinates.length > 0 && seat.chainEndsHere) {
    throw new OrchestrationError(
      'invalid_state',
      `Cannot promote "${params.seatId}" because it has chainEndsHere enabled and would inherit reports from "${oldManagerId}"; remove chainEndsHere first.`
    )
  }

  const oldManagerBinding = db.getSeatBinding(params.runId, oldManagerId)
  const oldManagerStatus = resolveLiveSeatStatus(db, params.runId, oldManagerId)
  if (oldManagerStatus !== 'failed' && oldManagerStatus !== 'vacant') {
    throw new OrchestrationError(
      'invalid_state',
      `Cannot promote "${params.seatId}" while manager "${oldManagerId}" is still ${oldManagerStatus}.`
    )
  }

  const rewiredEdges: ChartEdge[] = []
  const seenPairs = new Set<string>()
  for (const edge of blueprint.edges) {
    if (edge.kind !== 'manages') {
      rewiredEdges.push(edge)
      continue
    }
    if (edge.source === oldManagerId && edge.target === params.seatId) {
      continue
    }
    const nextSource = edge.source === oldManagerId ? params.seatId : edge.source
    const nextTarget = edge.target === oldManagerId ? params.seatId : edge.target
    if (nextSource === nextTarget) {
      continue
    }
    const pairKey = `${nextSource}\0${nextTarget}`
    if (seenPairs.has(pairKey)) {
      continue
    }
    seenPairs.add(pairKey)
    rewiredEdges.push({ ...edge, source: nextSource, target: nextTarget })
  }

  const updatedBlueprint: OrchestrationChartBlueprint = {
    ...blueprint,
    edges: rewiredEdges,
    updatedAt: new Date().toISOString()
  }
  db.updateRunBlueprintSnapshot(params.runId, updatedBlueprint)
  db.upsertSeatBinding({
    runId: params.runId,
    seatId: oldManagerId,
    taskId: oldManagerBinding?.taskId ?? null,
    dispatchId: oldManagerBinding?.dispatchId ?? null,
    agentHandle: oldManagerBinding?.agentHandle ?? null,
    orcaSessionId: oldManagerBinding?.orcaSessionId ?? null,
    status: 'vacant'
  })
  notifyChartRunChanged(db, params.runId)
  return {
    promoted: true,
    runId: params.runId,
    seatId: params.seatId,
    previousManagerSeatId: oldManagerId,
    blueprint: updatedBlueprint
  }
}
