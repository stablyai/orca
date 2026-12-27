import type { OrchestrationDb } from '../../db/orchestration-db'
import type { MessageRow } from '../../db/orchestration-records'
import type { StructuredMailboxParking } from '../structured-mail/structured-mailbox-parking'
import {
  shouldReleaseOrchestrationPointer,
  type OrchestrationMessageWaiter
} from '../terminal-pointer/mailbox-pointer-eligibility'
import {
  admitStructuredMailCard,
  type StructuredMailCardAdmission
} from './structured-mail-card-admission'
import type { StructuredMailPasses } from './structured-mail-passes'
import type { StructuredPointerTarget } from './structured-mailbox-pointer-delivery'

/** Re-offer only the message that failed, through the normal reservation and admission path. */
export function retryStructuredMessage<TWaiter extends OrchestrationMessageWaiter>({
  getAdmission,
  passes,
  parking,
  failed
}: {
  getAdmission: () => StructuredMailCardAdmission<TWaiter>
  passes: StructuredMailPasses
  parking: StructuredMailboxParking
  failed: (mailbox: string) => void
}) {
  return async (db: OrchestrationDb, message: MessageRow, target: StructuredPointerTarget) => {
    const admission = getAdmission()
    const { deps } = admission
    const mailbox = message.to_handle
    if (
      admission.authority.ended(mailbox) ||
      deps.host.mailHeld?.(target.sessionId, mailbox) ||
      admission.startRetry?.held(mailbox, target.sessionId) ||
      deps.host.chatGone?.(target.sessionId)
    ) {
      return false
    }
    if (passes.has(mailbox)) {
      return true
    }
    if (
      db.structuredMailSends.getStructuredMailSend(mailbox, message.id) ||
      shouldReleaseOrchestrationPointer(db, mailbox, [message], deps.getMessageWaiters(mailbox))
    ) {
      return false
    }
    const narrowed = deps.host.narrowBatch?.(target.sessionId, [message], mailbox)
    if (narrowed && narrowed.messages.length === 0) {
      return false
    }
    let retry = false
    await passes.run(
      mailbox,
      undefined,
      async () => {
        const step = await admitStructuredMailCard(
          // Item reminders have their own bounded retries. A refusal must not retry the inbox.
          message.type === 'escalation'
            ? admission
            : { ...admission, startRetry: undefined, redeliver: () => {} },
          db,
          mailbox,
          target,
          [message],
          deps.senderSnapshotReader?.() ?? deps.senderSnapshot
        )
        // A send rejected at once is in custody: its mailbox's watch, not this retry, follows it.
        const sent = db.structuredMailSends.getStructuredMailSend(mailbox, message.id)
        retry = step === 'park' && !sent
        if (sent) {
          parking.park(mailbox, target.sessionId)
        }
      },
      () => failed(mailbox)
    )
    return retry
  }
}
