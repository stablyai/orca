import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow, MessageType } from '../../db/orchestration-records'
import { OrchestrationError } from '../../orchestration-error'

export function federatedMessageNamesOnlyHome(
  params: { to?: string; run?: string },
  homeRunId: string
): boolean {
  return (
    (!params.to || params.to === `run:${homeRunId}`) && (!params.run || params.run === homeRunId)
  )
}

/** Reports and questions about the worker's own task; gates and handoffs stay with the Run's coordinator. */
export function isDispatchReportType(type: MessageType | undefined): boolean {
  return (
    type === undefined ||
    type === 'worker_done' ||
    type === 'heartbeat' ||
    type === 'escalation' ||
    type === 'status' ||
    type === 'question'
  )
}

/** The live Dispatch that started this one in the same Run: the worker it reports to. */
export function activeCreatorDispatch(
  db: OrchestrationDb,
  dispatch: Pick<DispatchContextRow, 'creator_dispatch_id' | 'run_id'>
): DispatchContextRow | undefined {
  const creator = dispatch.creator_dispatch_id
    ? db.dispatches.getDispatchContextById(dispatch.creator_dispatch_id)
    : undefined
  return creator &&
    creator.run_id === dispatch.run_id &&
    (creator.status === 'pending' || creator.status === 'dispatched')
    ? creator
    : undefined
}

/** Resolve the live creator or Run on each send so helpers follow creator settlement without rewriting routes. */
export function dispatchReportMailbox(
  db: OrchestrationDb,
  dispatch: Pick<DispatchContextRow, 'creator_dispatch_id' | 'run_id'>
): string {
  const creator = activeCreatorDispatch(db, dispatch)
  return creator ? `dispatch:${creator.id}` : `run:${dispatch.run_id}`
}

/** Fill an omitted report recipient from the live creator, or from the Run when none remains. */
export function fillOmittedDispatchReportRecipient(
  db: OrchestrationDb,
  routing: { run?: { id: string }; dispatchId?: string },
  params: { to?: string; type?: MessageType }
): {
  to: string | undefined
  reporting: DispatchContextRow | undefined
  implicitRecipient: boolean
} {
  const implicitRecipient = !params.to
  let to = params.to
  let reporting: DispatchContextRow | undefined
  if (
    routing.run &&
    (!to || ((params.type === 'worker_done' || params.type === 'heartbeat') && routing.dispatchId))
  ) {
    reporting =
      routing.dispatchId && isDispatchReportType(params.type)
        ? db.dispatches.getDispatchContextById(routing.dispatchId)
        : undefined
    to = reporting ? dispatchReportMailbox(db, reporting) : `run:${routing.run.id}`
  }
  return { to, reporting, implicitRecipient }
}

/** Re-read an omitted report recipient after awaits so a settled creator falls back to the Run. */
export function currentImplicitReportMailbox(
  db: OrchestrationDb,
  reporting: Pick<DispatchContextRow, 'creator_dispatch_id' | 'run_id'> | undefined,
  to: string,
  implicitRecipient: boolean
): string {
  if (!implicitRecipient || !reporting) {
    return to
  }
  if (to.startsWith('dispatch:')) {
    return dispatchReportMailbox(db, reporting)
  }
  // A live creator that now coordinates another Run keeps that Run mailbox; settlement falls back.
  if (
    to.startsWith('run:') &&
    to !== `run:${reporting.run_id}` &&
    !activeCreatorDispatch(db, reporting)
  ) {
    return `run:${reporting.run_id}`
  }
  return to
}

/** An unmatched `--item` check can throw after the creator settled; omitted mail then belongs on the Run. */
export function mailboxAfterUnmatchedItemError(
  error: unknown,
  db: OrchestrationDb,
  reporting: Pick<DispatchContextRow, 'creator_dispatch_id' | 'run_id'> | undefined,
  to: string,
  implicitRecipient: boolean
): string {
  const refreshed = currentImplicitReportMailbox(db, reporting, to, implicitRecipient)
  if (
    error instanceof OrchestrationError &&
    error.code === 'invalid_argument' &&
    implicitRecipient &&
    reporting &&
    refreshed === `run:${reporting.run_id}`
  ) {
    return refreshed
  }
  throw error
}
