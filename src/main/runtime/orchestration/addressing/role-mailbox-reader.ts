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
    const run = db.getRun(mailbox.slice('run:'.length))
    return !!run && runBoundToCoordinator(run, party)
  }
  if (mailbox.startsWith('dispatch:')) {
    const dispatch = db.getActiveDispatchForIdentity(party.address, party.paneKey ?? undefined)
    return dispatch?.id === mailbox.slice('dispatch:'.length)
  }
  return false
}

/** The `run:<id>` and `dispatch:<id>` mailboxes `party` reads now (the reverse of `partyReadsRoleMailbox`). */
export function roleMailboxesOf(db: OrchestrationDb, party: OrchestrationPartyIdentity): string[] {
  const dispatch = db.getActiveDispatchForIdentity(party.address, party.paneKey ?? undefined)
  return [
    ...db.runsBoundToCoordinator(party).map((run) => `run:${run.id}`),
    ...(dispatch ? [`dispatch:${dispatch.id}`] : [])
  ]
}
