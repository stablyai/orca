import type { OrchestrationDb } from '../db/orchestration-db'
import type { OrchestrationPartyIdentity } from '../../../../shared/orchestration/mailbox/orchestration-party-identity'
import { runBoundToCoordinator } from './orchestration-caller-identity'

/** Whether `party` reads the `run:<id>` or `dispatch:<id>` mailbox now: it coordinates that Run, or
 *  holds that Dispatch. False for any other address. */
export function partyReadsRoleMailbox(
  db: OrchestrationDb,
  mailbox: string,
  party: OrchestrationPartyIdentity
): boolean {
  if (mailbox.startsWith('run:')) {
    const run = db.runs.getRun(mailbox.slice('run:'.length))
    return !!run && runBoundToCoordinator(run, party)
  }
  if (mailbox.startsWith('dispatch:')) {
    const dispatch = db.dispatchLookup.getActiveDispatchForIdentity(
      party.address,
      party.paneKey ?? undefined
    )
    return dispatch?.id === mailbox.slice('dispatch:'.length)
  }
  return false
}

/** Whether mail to `mailbox` is `party`'s: its own address, or the Run or Dispatch mailbox it reads. */
export function partyReadsMail(
  db: OrchestrationDb,
  mailbox: string,
  party: OrchestrationPartyIdentity
): boolean {
  return party.address === mailbox || partyReadsRoleMailbox(db, mailbox, party)
}

/** The `run:<id>` and `dispatch:<id>` mailboxes `party` reads now (the reverse of `partyReadsRoleMailbox`). */
export function roleMailboxesOf(db: OrchestrationDb, party: OrchestrationPartyIdentity): string[] {
  const local = db.dispatchLookup.getActiveDispatchForIdentity(
    party.address,
    party.paneKey ?? undefined
  )
  // A Dispatch from a paired Orca has no local row, only an active remote attachment.
  const dispatchId =
    local?.id ??
    (party.paneKey
      ? db.remoteStops.findActiveRemoteAttachmentForPane(party.paneKey)?.dispatch_id
      : undefined)
  return [
    ...db.runs.runsBoundToCoordinator(party).map((run) => `run:${run.id}`),
    ...(dispatchId ? [`dispatch:${dispatchId}`] : [])
  ]
}
