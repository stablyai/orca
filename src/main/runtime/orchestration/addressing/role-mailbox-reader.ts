import type { OrchestrationDb } from '../db/orchestration-db'
import type { OrchestrationPartyIdentity } from '../../../../shared/orchestration/mailbox/orchestration-party-identity'

/** Whether `party` reads the `run:<id>` or `dispatch:<id>` mailbox now: it coordinates that Run, or
 *  holds that Dispatch. False for any other address. */
export function partyReadsRoleMailbox(
  db: OrchestrationDb,
  mailbox: string,
  party: OrchestrationPartyIdentity
): boolean {
  if (mailbox.startsWith('run:')) {
    return db.getCoordinatedRun(party, mailbox.slice('run:'.length)) !== undefined
  }
  if (mailbox.startsWith('dispatch:')) {
    const dispatch = db.getActiveDispatchForIdentity(party.address, party.paneKey ?? undefined)
    return dispatch?.id === mailbox.slice('dispatch:'.length)
  }
  return false
}
