import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  parseOrcaSessionAddress
} from '../../../../shared/agent-session/identity/orca-session-address'
import type {
  ChartEdgeLiveState,
  ChartSeatLiveState,
  ChartSeatLiveStatus,
  ChartSeatOpenTarget
} from '../../../../shared/orchestration/charts/chart-live-types'
import type { OrchestrationChartBlueprint } from '../../../../shared/orchestration/charts/chart-schema'
import type { SeatBindingRecord } from '../db/charts/chart-store-types'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { DispatchContextRow, TaskRow, WorkerDispatchRow } from '../db/orchestration-records'
import { exposeUtcTimestamp } from '../db/utc-timestamp'

const RECENT_HOP_WINDOW_MS = 5_000

export function normalizeTimestampMs(raw: string): number {
  const normalized = exposeUtcTimestamp(raw) ?? raw
  const parsed = Date.parse(normalized)
  return Number.isNaN(parsed) ? 0 : parsed
}

export function buildSeatOpenTarget(
  binding: SeatBindingRecord | undefined,
  dispatch: DispatchContextRow | undefined,
  worker: WorkerDispatchRow | undefined
): ChartSeatOpenTarget | undefined {
  const sessionId =
    dispatch?.assignee_orca_session_id ??
    binding?.orcaSessionId ??
    (binding?.agentHandle ? parseOrcaSessionAddress(binding.agentHandle) : null)
  if (sessionId) {
    return {
      kind: 'chat',
      sessionId,
      worktreeId: worker?.worktree_id ?? ''
    }
  }
  const handle = dispatch?.assignee_handle ?? binding?.agentHandle
  if (handle && !handle.startsWith('orca_session_id:')) {
    return { kind: 'terminal', handle }
  }
  const dispatchId = dispatch?.id ?? binding?.dispatchId
  if (dispatchId) {
    return { kind: 'dispatch', address: `dispatch:${dispatchId}` }
  }
  return undefined
}

export function computeSeatStatus(args: {
  binding: SeatBindingRecord | undefined
  task: TaskRow | undefined
  dispatch: DispatchContextRow | undefined
  worker: WorkerDispatchRow | undefined
  pendingGatesCount: number
  pendingApprovalsCount: number
}): ChartSeatLiveStatus {
  const { binding, task, dispatch, worker, pendingGatesCount, pendingApprovalsCount } = args
  if (binding?.status === 'vacant') {
    return 'vacant'
  }
  if (binding?.status === 'failed' && worker?.state !== 'starting' && worker?.state !== 'ready') {
    return 'failed'
  }
  if (pendingGatesCount > 0 || pendingApprovalsCount > 0 || binding?.status === 'needs_you') {
    return 'needs_you'
  }
  if (worker?.state === 'starting') {
    return 'starting'
  }
  if (dispatch && (dispatch.status === 'pending' || dispatch.status === 'dispatched')) {
    if (worker && ['failed', 'stopped', 'abandoned'].includes(worker.state)) {
      return 'failed'
    }
    return 'running'
  }
  if (task?.status === 'completed' || binding?.status === 'done') {
    return 'done'
  }
  if (
    task?.status === 'failed' ||
    dispatch?.status === 'failed' ||
    dispatch?.status === 'circuit_broken' ||
    binding?.status === 'failed'
  ) {
    return 'failed'
  }
  if (binding?.status === 'running') {
    return 'running'
  }
  return 'waiting'
}

export function resolveLiveSeatStatus(
  db: OrchestrationDb,
  runId: string,
  seatId: string
): ChartSeatLiveStatus {
  const binding = db.getSeatBinding(runId, seatId) ?? undefined
  const task = binding?.taskId ? db.getTask(binding.taskId) : undefined
  const dispatch = binding?.dispatchId
    ? db.getDispatchContextById(binding.dispatchId)
    : task
      ? db.getDispatchContext(task.id)
      : undefined
  const worker = dispatch ? db.getWorkerDispatch(dispatch.id) : undefined
  const pendingGatesCount = task
    ? db.listGates({ taskId: task.id, status: 'pending' }).filter((g) => g.run_id === runId).length
    : 0
  return computeSeatStatus({
    binding,
    task,
    dispatch,
    worker,
    pendingGatesCount,
    pendingApprovalsCount: 0
  })
}

export function hasDeadOrVacantManagerAncestor(
  seatId: string,
  parentBySeatId: ReadonlyMap<string, string>,
  statusBySeatId: ReadonlyMap<string, ChartSeatLiveStatus>,
  maxHops: number
): boolean {
  let cursor = parentBySeatId.get(seatId)
  for (let steps = 0; cursor && steps < maxHops; steps += 1) {
    const ancestorStatus = statusBySeatId.get(cursor)
    if (ancestorStatus === 'failed' || ancestorStatus === 'vacant') {
      return true
    }
    cursor = parentBySeatId.get(cursor)
  }
  return false
}

function resolveSeatIdByMessageAddress(
  address: string,
  seatByAddress: ReadonlyMap<string, string>
): string | undefined {
  const direct = seatByAddress.get(address)
  if (direct) {
    return direct
  }
  const sessionId = parseOrcaSessionAddress(address)
  return sessionId ? seatByAddress.get(sessionId) : undefined
}

export function buildChartEdgeLiveStates(args: {
  db: OrchestrationDb
  runId: string
  blueprint: OrchestrationChartBlueprint
  seats: readonly ChartSeatLiveState[]
  now: number
}): ChartEdgeLiveState[] {
  const { db, runId, blueprint, seats, now } = args
  const seatStateById = new Map(seats.map((s) => [s.seatId, s]))
  const seatByAddress = new Map<string, string>()
  for (const seat of seats) {
    if (seat.dispatchId) {
      seatByAddress.set(`dispatch:${seat.dispatchId}`, seat.seatId)
    }
    if (seat.agentHandle) {
      seatByAddress.set(seat.agentHandle, seat.seatId)
    }
    if (seat.orcaSessionId) {
      seatByAddress.set(seat.orcaSessionId, seat.seatId)
      if (isOrcaSessionId(seat.orcaSessionId)) {
        seatByAddress.set(formatOrcaSessionAddress(seat.orcaSessionId), seat.seatId)
      }
    }
  }

  const lastHopByPair = new Map<string, string>()
  const recentMessagesRaw = db.db
    .prepare(
      `SELECT from_handle, to_handle, created_at FROM messages
       WHERE run_id = ? ORDER BY sequence DESC LIMIT 50`
    )
    .all(runId)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: explicit SELECT matches row shape.
  const recentMessages = recentMessagesRaw as {
    from_handle: string
    to_handle: string
    created_at: string
  }[]
  for (const msg of recentMessages) {
    const fromSeat = resolveSeatIdByMessageAddress(msg.from_handle, seatByAddress)
    const toSeat = resolveSeatIdByMessageAddress(msg.to_handle, seatByAddress)
    if (fromSeat && toSeat && fromSeat !== toSeat) {
      const key = `${fromSeat}\0${toSeat}`
      if (!lastHopByPair.has(key)) {
        lastHopByPair.set(key, exposeUtcTimestamp(msg.created_at) ?? msg.created_at)
      }
    }
  }

  return blueprint.edges.map((edge) => {
    const rejectCount = db.getPipelineEdgeRejectCount(runId, edge.id)
    const escalation = db.findPipelineGateEscalation(runId, edge.id)
    const targetSeat = seatStateById.get(edge.target)
    const forwardHopAt = lastHopByPair.get(`${edge.source}\0${edge.target}`)
    const reverseHopAt = lastHopByPair.get(`${edge.target}\0${edge.source}`)
    const lastHopAt =
      forwardHopAt && reverseHopAt
        ? normalizeTimestampMs(forwardHopAt) >= normalizeTimestampMs(reverseHopAt)
          ? forwardHopAt
          : reverseHopAt
        : (forwardHopAt ?? reverseHopAt)
    const activePulse =
      lastHopAt !== undefined && now - normalizeTimestampMs(lastHopAt) <= RECENT_HOP_WINDOW_MS
    const quarantined =
      blueprint.shape === 'hierarchy'
        ? Boolean(targetSeat?.orphanedBranch)
        : Boolean(escalation?.gateId && targetSeat?.pendingGateId === escalation.gateId)
    return {
      edgeId: edge.id,
      activePulse,
      ...(lastHopAt ? { lastHopAt } : {}),
      rejectCount,
      ...(edge.gate?.enabled ? { maxRejectRounds: edge.gate.maxRejectRounds } : {}),
      ...(escalation?.gateId ? { escalatedGateId: escalation.gateId } : {}),
      quarantined
    }
  })
}
