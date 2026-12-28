import type { OrchestrationDb } from '../../db/orchestration-db'
import { isEquivalentPaneKey } from '../../db/pane-key-match'
import { dispatchReadsMail } from '../../db/dispatch-mailbox-selection'
import { liveDispatchMailboxes } from '../routing/live-dispatch-mailboxes'
import type { OrchestrationMailboxTerminal } from '../routing/mailbox-owner'
import type { MailboxDeliveryHold } from './mailbox-delivery-hold'

/** Whether the terminal delivery found for a mailbox reads it; null when it does. A Run or Dispatch the
 *  terminal holds is read under its own name, even beside a newer helper Run. Never loads the owner's
 *  full list of Runs bound to the pane: a receipt runs on every send. */
export function receiptMailboxOwnershipHold(
  db: OrchestrationDb,
  terminal: Pick<OrchestrationMailboxTerminal, 'handle' | 'paneKeys'>,
  mailbox: string
): MailboxDeliveryHold | null {
  const { handle, paneKeys } = terminal
  const notRead = (reads: string | null): MailboxDeliveryHold => ({
    kind: 'not-read',
    terminal: handle,
    reads
  })
  if (mailbox.startsWith('run:')) {
    const run = db.runs.getRun(mailbox.slice('run:'.length))
    if (run?.shared) {
      return paneKeys.some((paneKey) =>
        db.runs.getCoordinatedRun({ terminalHandle: handle, paneKey, orcaSessionId: null }, run.id)
      )
        ? null
        : notRead(currentMailbox(db, terminal))
    }
    const runPane = run && !run.legacy ? run.coordinator_pane_key : null
    const bound = !!runPane && paneKeys.some((paneKey) => isEquivalentPaneKey(runPane, paneKey))
    return bound ? null : notRead(currentMailbox(db, terminal))
  }
  if (mailbox.startsWith('dispatch:')) {
    const held = liveDispatchMailboxes(db, terminal).some(({ id }) => mailbox === `dispatch:${id}`)
    return held ? null : notRead(currentMailbox(db, terminal))
  }
  // Send routing moved direct mail for a pane with a local Run or Dispatch to that mailbox; a
  // remote-attached pane reads only its Task's mail, so direct mail stays unread there.
  return paneKeys.some((paneKey) => db.remoteStops.findActiveRemoteAttachmentForPane(paneKey))
    ? { kind: 'unreachable', terminal: handle }
    : null
}

/** The mailbox a terminal's own check reads now, which mail to its handle reaches; null when
 *  worker-stop fenced its Dispatch, or it is remote-attached, whose Task mailbox only its home writes. */
function currentMailbox(
  db: OrchestrationDb,
  terminal: Pick<OrchestrationMailboxTerminal, 'handle' | 'paneKeys'>
): string | null {
  const { handle, paneKeys } = terminal
  for (const paneKey of paneKeys) {
    const run = db.runs.getCurrentRunForPane(paneKey)
    if (run) {
      return `run:${run.id}`
    }
  }
  for (const paneKey of paneKeys) {
    const dispatch = db.dispatchLookup.getActiveDispatchForIdentity(handle, paneKey)
    if (dispatch) {
      return dispatchReadsMail(dispatch) ? `dispatch:${dispatch.id}` : null
    }
  }
  return paneKeys.some((paneKey) => db.remoteStops.findActiveRemoteAttachmentForPane(paneKey))
    ? null
    : handle
}
