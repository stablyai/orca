import type { DispatchContextRow } from '../../../../orchestration/db/orchestration-records'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { isEquivalentPaneKey } from '../../../../orchestration/db/pane-key-match'
import { dispatchReadsMail } from '../../../../orchestration/db/dispatch-mailbox-selection'
import { finishedWorkerDispatch } from './finished-worker-mail'

export const DISPATCH_FENCED_MESSAGE =
  'This process no longer owns its Dispatch: the Attempt was re-attached to another worker or settled. Stop; do not send worker_done and do not retry the check.'

export function dispatchFenced(): OrchestrationError {
  return new OrchestrationError('consumer_fenced', DISPATCH_FENCED_MESSAGE)
}

/** The caller of a named check may be a worker that lost the Dispatch, or one that never held it. */
export function namedDispatchRefused(dispatchId: string): OrchestrationError {
  return new OrchestrationError(
    'consumer_fenced',
    `Dispatch ${dispatchId} is not an active Dispatch of this terminal, so nothing was read. If this process was its worker, the Attempt was re-attached to another worker or settled: stop, do not send worker_done and do not retry the check. Otherwise run check without --dispatch.`
  )
}

/** Delivery fencing is generic; a worker needs to hear that it lost the Dispatch, not the Run. */
export function asDispatchFence(error: unknown): unknown {
  return error instanceof OrchestrationError && error.code === 'consumer_fenced'
    ? dispatchFenced()
    : error
}

// Handle lookup wins over pane metadata; reject stale processes whose Dispatch moved to another pane,
// and a worker that worker-stop fenced.
export function callerHoldsDispatch(
  dispatch: Pick<DispatchContextRow, 'assignee_pane_key' | 'status' | 'capability_revoked_at'>,
  paneKey: string | undefined
): boolean {
  return (
    dispatchReadsMail(dispatch) &&
    (paneKey === undefined ||
      dispatch.assignee_pane_key === null ||
      isEquivalentPaneKey(dispatch.assignee_pane_key, paneKey))
  )
}

/** The local Dispatch a check reads: the one it named, or the caller's newest. */
export function findCheckedDispatch(
  db: OrchestrationDb,
  caller: { handle: string; paneKey: string | undefined; named: string | undefined }
): DispatchContextRow | undefined {
  return caller.named === undefined
    ? db.dispatchLookup.getActiveDispatchForIdentity(caller.handle, caller.paneKey)
    : db.dispatchLookup
        .getActiveDispatchMailboxOwners(caller.handle, caller.paneKey)
        .find((dispatch) => dispatch.id === caller.named)
}

/** The mailbox of a Dispatch this same caller completed, here or for another Orca. */
export function findCompletedDispatchMailbox(
  db: OrchestrationDb,
  caller: Parameters<typeof finishedWorkerDispatch>[1],
  dispatchId: string
): { runId: string; dispatchId: string } | undefined {
  const dispatch = db.dispatches.getDispatchContextById(dispatchId)
  if (dispatch) {
    const routing = { run: undefined, dispatchId, dispatch }
    return finishedWorkerDispatch(db, caller, routing, undefined)?.status === 'completed'
      ? { runId: dispatch.run_id, dispatchId }
      : undefined
  }
  const attachment = db.remoteAttachments.getRemoteDispatchAttachment(dispatchId)
  return attachment?.state === 'succeeded' &&
    db.remoteAuthority.isRemoteAttachmentProcessCurrent({
      dispatchId,
      paneKey: caller.paneKey,
      processIncarnation: caller.processIncarnation() ?? null
    })
    ? { runId: attachment.home_run_id, dispatchId }
    : undefined
}

/** Refuse consuming reads after abandoned/stopped/failed Attempts; an empty checkpoint would let the loser keep working.
 * Completed Attempts free the terminal for direct mail. Retry-eligible settlement already fails/circuit-breaks Dispatch. */
export function isSupersededDispatch(dispatch: DispatchContextRow): boolean {
  return dispatch.status === 'failed' || dispatch.status === 'circuit_broken'
}
