import { parseOrcaSessionAddress } from '../../../../../../shared/agent-session/identity/orca-session-address'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { resolveOrchestrationParty } from '../../../../orchestration/addressing/orchestration-party'
import { listReturnedPlainMail } from '../../../../orchestration/db/messages/plain-dispatch-mail'
import { captureReportedWorkerResumeSession } from '../worker/follow-up/worker-resume-session-capture'
import { continueUnreadWorkerMail } from './settled-worker-follow-through'

/** What the sender named, before routing rewrote `addressed` to the `mailbox` that holds the mail. */
export function addressedRecipient(
  db: OrchestrationDb,
  addressed: string | undefined,
  mailbox: string
) {
  return {
    addressedSession: parseOrcaSessionAddress(addressed) ?? undefined,
    // A worker's own address stays plain mail, even while its Dispatch holds it.
    workerAddress:
      addressed && mailbox.startsWith('dispatch:') && !addressed.startsWith('dispatch:')
        ? resolveOrchestrationParty(addressed, db).address
        : undefined
  }
}

/** After a report settles (or replays): save the worker's conversation, wake what returned to its
 *  address, then continue Dispatch mail it never read. */
export function followThroughWorkerReport(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  dispatchId: string | undefined
): void {
  if (!dispatchId) {
    return
  }
  captureReportedWorkerResumeSession(runtime, db, dispatchId)
  wakeReturnedPlainMail(runtime, db, dispatchId)
  continueUnreadWorkerMail(runtime, db, dispatchId)
}

function wakeReturnedPlainMail(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  dispatchId: string
): void {
  const returned = listReturnedPlainMail(db, dispatchId)
  if (returned.length === 0) {
    return
  }
  runtime.withdrawStaleChatMail([`dispatch:${dispatchId}`])
  for (const { address, type } of returned) {
    runtime.notifyMessageArrived(address, type)
  }
}
