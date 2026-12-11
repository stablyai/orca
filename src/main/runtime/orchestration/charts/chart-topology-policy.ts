import { parseOrcaSessionAddress } from '../../../../shared/agent-session/identity/orca-session-address'
import type {
  ChartSeat,
  OrchestrationChartBlueprint
} from '../../../../shared/orchestration/charts/chart-schema'
import type { SeatBindingRecord } from '../db/charts/chart-store-types'
import type { OrchestrationDb } from '../db/orchestration-db'
import { OrchestrationError } from '../orchestration-error'
import { notifyChartRunChanged } from './chart-run-events'
import { resolveLiveSeatStatus } from './chart-run-snapshot-builders'

const UPWARD_REPORT_TYPES = new Set([
  'worker_done',
  'escalation',
  'question',
  'status',
  'reply',
  'heartbeat',
  'handoff',
  'merge_ready',
  'decision_gate'
])

export function formatSeatLabel(seat: ChartSeat): string {
  return `${seat.role} [${seat.id}]`
}

function directManagerSeatId(
  blueprint: OrchestrationChartBlueprint,
  seatId: string
): string | null {
  return blueprint.edges.find((e) => e.kind === 'manages' && e.target === seatId)?.source ?? null
}

export function directSubordinateSeatIds(
  blueprint: OrchestrationChartBlueprint,
  seatId: string
): string[] {
  return blueprint.edges
    .filter((e) => e.kind === 'manages' && e.source === seatId)
    .map((e) => e.target)
}

export function resolveHierarchyExpectedRoute(
  blueprint: OrchestrationChartBlueprint,
  fromSeatId: string
): string {
  const seatById = new Map(blueprint.seats.map((s) => [s.id, s]))
  const managerId = directManagerSeatId(blueprint, fromSeatId)
  const subordinateIds = directSubordinateSeatIds(blueprint, fromSeatId)
  const parts: string[] = []
  if (managerId && seatById.get(managerId)) {
    parts.push(`Report up to ${formatSeatLabel(seatById.get(managerId)!)}`)
  } else {
    parts.push('Report to Run coordinator')
  }
  if (subordinateIds.length > 0) {
    const labels = subordinateIds
      .map((id) => seatById.get(id))
      .filter((s): s is ChartSeat => s !== undefined)
      .map(formatSeatLabel)
    if (labels.length > 0) {
      parts.push(`Assign down to ${labels.join(', ')}`)
    }
  }
  return parts.join('; ')
}

export function resolveSeatByMessageAddress(
  db: OrchestrationDb,
  runId: string,
  address: string,
  explicitDispatchId?: string
): SeatBindingRecord | null {
  const dispatchId =
    explicitDispatchId ??
    (address.startsWith('dispatch:') ? address.slice('dispatch:'.length) : undefined)
  const orcaSessionId = parseOrcaSessionAddress(address)
  return db.findSeatByIdentity(runId, {
    dispatchId,
    orcaSessionId,
    agentHandle: dispatchId || orcaSessionId ? undefined : address
  })
}

export function recordAndThrowHierarchyRefusal(
  db: OrchestrationDb,
  input: {
    runId: string
    fromSeatId: string | null
    toSeatId: string | null
    fromHandle: string
    toHandle: string
    attemptedAction: string
    expectedRoute: string
    reason: string
  }
): never {
  db.recordChartRefusal({
    runId: input.runId,
    fromSeatId: input.fromSeatId,
    toSeatId: input.toSeatId,
    fromHandle: input.fromHandle,
    toHandle: input.toHandle,
    attemptedAction: input.attemptedAction,
    expectedRoute: input.expectedRoute,
    reason: input.reason
  })
  notifyChartRunChanged(db, input.runId)
  throw new OrchestrationError(
    'hierarchy_routing_refused',
    `${input.reason} Allowed route: ${input.expectedRoute}.`,
    {
      effectsApplied: false,
      fromSeatId: input.fromSeatId,
      toSeatId: input.toSeatId,
      expectedRoute: input.expectedRoute
    }
  )
}

export function assertHierarchySendAllowed(
  db: OrchestrationDb,
  input: {
    runId?: string
    fromHandle: string
    senderDispatchId?: string
    senderSessionId?: string | null
    to: string
    addressedDispatchId?: string
    messageType: string
  }
): void {
  if (!input.runId || !db.hasAnyRunBlueprints()) {
    return
  }
  const runBlueprint = db.getRunBlueprint(input.runId)
  if (!runBlueprint || runBlueprint.shape !== 'hierarchy') {
    return
  }

  const fromSeat =
    resolveSeatByMessageAddress(db, input.runId, input.fromHandle, input.senderDispatchId) ??
    (input.senderSessionId
      ? db.findSeatByIdentity(input.runId, { orcaSessionId: input.senderSessionId })
      : null)
  if (!fromSeat) {
    return
  }

  const { blueprint } = runBlueprint
  const seatById = new Map(blueprint.seats.map((s) => [s.id, s]))
  const fromSeatDef = seatById.get(fromSeat.seatId)
  const managerId = directManagerSeatId(blueprint, fromSeat.seatId)
  const expectedRoute = resolveHierarchyExpectedRoute(blueprint, fromSeat.seatId)

  const runRow = db.getRun(input.runId)
  const isRunMailbox =
    input.to === `run:${input.runId}` ||
    (runRow?.coordinator_handle !== null && input.to === runRow?.coordinator_handle)

  if (isRunMailbox) {
    if (!managerId) {
      return
    }
    const managerStatus = resolveLiveSeatStatus(db, input.runId, managerId)
    const managerMissing = managerStatus === 'failed' || managerStatus === 'vacant'
    const chainEndDone = fromSeatDef?.chainEndsHere === true && input.messageType === 'worker_done'
    if (managerMissing || chainEndDone) {
      return
    }
    const managerDef = seatById.get(managerId)
    recordAndThrowHierarchyRefusal(db, {
      runId: input.runId,
      fromSeatId: fromSeat.seatId,
      toSeatId: null,
      fromHandle: input.fromHandle,
      toHandle: input.to,
      attemptedAction: `send:${input.messageType}`,
      expectedRoute,
      reason: `Hierarchy policy blocks ${fromSeatDef ? formatSeatLabel(fromSeatDef) : fromSeat.seatId} from bypassing direct manager ${managerDef ? formatSeatLabel(managerDef) : managerId}.`
    })
  }

  const toSeat = resolveSeatByMessageAddress(db, input.runId, input.to, input.addressedDispatchId)
  if (!toSeat || toSeat.seatId === fromSeat.seatId) {
    return
  }

  const toSeatDef = seatById.get(toSeat.seatId)
  const isDirectSubordinate = blueprint.edges.some(
    (e) => e.kind === 'manages' && e.source === fromSeat.seatId && e.target === toSeat.seatId
  )
  if (isDirectSubordinate) {
    return
  }

  const isDirectManager = managerId === toSeat.seatId
  if (isDirectManager) {
    if (UPWARD_REPORT_TYPES.has(input.messageType)) {
      return
    }
    recordAndThrowHierarchyRefusal(db, {
      runId: input.runId,
      fromSeatId: fromSeat.seatId,
      toSeatId: toSeat.seatId,
      fromHandle: input.fromHandle,
      toHandle: input.to,
      attemptedAction: `send:${input.messageType}`,
      expectedRoute,
      reason: `${fromSeatDef ? formatSeatLabel(fromSeatDef) : fromSeat.seatId} cannot send downward "${input.messageType}" command to direct manager ${toSeatDef ? formatSeatLabel(toSeatDef) : toSeat.seatId}.`
    })
  }

  recordAndThrowHierarchyRefusal(db, {
    runId: input.runId,
    fromSeatId: fromSeat.seatId,
    toSeatId: toSeat.seatId,
    fromHandle: input.fromHandle,
    toHandle: input.to,
    attemptedAction: `send:${input.messageType}`,
    expectedRoute,
    reason: `Hierarchy policy blocks ${fromSeatDef ? formatSeatLabel(fromSeatDef) : fromSeat.seatId} from messaging non-adjacent seat ${toSeatDef ? formatSeatLabel(toSeatDef) : toSeat.seatId}.`
  })
}

export function checkHierarchySend(
  db: OrchestrationDb,
  runId: string | undefined,
  fromHandle: string,
  to: string,
  messageType: string | undefined,
  senderDispatchId: string | undefined,
  senderSessionId: string | null | undefined
): void {
  if (!db.hasAnyRunBlueprints()) {
    return
  }
  const addressedDispatchId = to.startsWith('dispatch:') ? to.slice('dispatch:'.length) : undefined
  const effectiveRunId =
    runId ??
    (addressedDispatchId ? db.getDispatchContextById(addressedDispatchId)?.run_id : undefined)
  if (!effectiveRunId) {
    return
  }
  assertHierarchySendAllowed(db, {
    runId: effectiveRunId,
    fromHandle,
    to,
    addressedDispatchId,
    messageType: messageType ?? 'status',
    senderDispatchId,
    senderSessionId
  })
}
