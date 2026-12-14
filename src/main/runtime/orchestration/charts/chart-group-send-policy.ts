import type { OrchestrationDb } from '../db/orchestration-db'
import {
  assertHierarchySendAllowed,
  formatSeatLabel,
  recordAndThrowHierarchyRefusal,
  resolveHierarchyExpectedRoute,
  resolveSeatByMessageAddress
} from './chart-topology-policy'

export type GroupHierarchyCheckInput = {
  runId?: string
  fromHandle: string
  senderDispatchId?: string
  senderSessionId?: string | null
  groupAddress: string
  messageType?: string
  recipients: readonly { to: string; runId?: string }[]
}

export function assertHierarchyGroupSendAllowed(
  db: OrchestrationDb,
  input: GroupHierarchyCheckInput
): void {
  if (!db.hasAnyRunBlueprints()) {
    return
  }
  const senderDispatch = input.senderDispatchId
    ? db.getDispatchContextById(input.senderDispatchId)
    : undefined
  const effectiveRunId = input.runId ?? senderDispatch?.run_id
  if (!effectiveRunId) {
    return
  }
  const runBlueprint = db.getRunBlueprint(effectiveRunId)
  if (!runBlueprint || runBlueprint.shape !== 'hierarchy') {
    return
  }
  const fromSeat =
    resolveSeatByMessageAddress(db, effectiveRunId, input.fromHandle, input.senderDispatchId) ??
    (input.senderSessionId
      ? db.findSeatByIdentity(effectiveRunId, { orcaSessionId: input.senderSessionId })
      : null)
  if (!fromSeat) {
    return
  }

  const messageType = input.messageType ?? 'status'
  const seatById = new Map(runBlueprint.blueprint.seats.map((s) => [s.id, s]))
  const fromSeatDef = seatById.get(fromSeat.seatId)
  const expectedRoute = resolveHierarchyExpectedRoute(runBlueprint.blueprint, fromSeat.seatId)
  const runRow = db.getRun(effectiveRunId)

  for (const recipient of input.recipients) {
    if (recipient.runId && recipient.runId !== effectiveRunId) {
      recordAndThrowHierarchyRefusal(db, {
        runId: effectiveRunId,
        fromSeatId: fromSeat.seatId,
        toSeatId: null,
        fromHandle: input.fromHandle,
        toHandle: recipient.to,
        attemptedAction: `send_group:${input.groupAddress}:${messageType}`,
        expectedRoute,
        reason: `Hierarchy policy blocks ${fromSeatDef ? formatSeatLabel(fromSeatDef) : fromSeat.seatId} from broadcasting via ${input.groupAddress} outside Run ${effectiveRunId}.`
      })
    }
    const isRunMailbox =
      recipient.to === `run:${effectiveRunId}` ||
      (runRow?.coordinator_handle !== null && recipient.to === runRow?.coordinator_handle)
    const addressedDispatchId = recipient.to.startsWith('dispatch:')
      ? recipient.to.slice('dispatch:'.length)
      : undefined
    const toSeat = isRunMailbox
      ? null
      : resolveSeatByMessageAddress(db, effectiveRunId, recipient.to, addressedDispatchId)
    if (!isRunMailbox && !toSeat) {
      recordAndThrowHierarchyRefusal(db, {
        runId: effectiveRunId,
        fromSeatId: fromSeat.seatId,
        toSeatId: null,
        fromHandle: input.fromHandle,
        toHandle: recipient.to,
        attemptedAction: `send_group:${input.groupAddress}:${messageType}`,
        expectedRoute,
        reason: `Hierarchy policy blocks ${fromSeatDef ? formatSeatLabel(fromSeatDef) : fromSeat.seatId} from broadcasting via ${input.groupAddress} to off-hierarchy recipient ${recipient.to}.`
      })
    }
    assertHierarchySendAllowed(db, {
      runId: effectiveRunId,
      fromHandle: input.fromHandle,
      senderDispatchId: input.senderDispatchId,
      senderSessionId: input.senderSessionId,
      to: recipient.to,
      addressedDispatchId,
      messageType
    })
  }
}
