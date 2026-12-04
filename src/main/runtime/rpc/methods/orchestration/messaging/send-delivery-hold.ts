import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { structuredMailboxCustody } from '../../../../orchestration/mailbox/routing/structured-session-mail-target'
import { readStructuredMailAdmitFacts } from '../../../../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host'
import {
  describeMailboxDeliveryHold,
  readMailboxDeliveryHold,
  type MailboxDeliveryHold
} from '../../../../orchestration/mailbox/delivery-hold/mailbox-delivery-hold'
import {
  armStrandedDispatchMail,
  listActiveDispatchesWithUnreadMail
} from '../../../../orchestration/workers/reports/unread-worker-mail-bounce'
import type { SendRecipientWarning } from './recipient-routing'

type HoldRuntime = Pick<
  OrcaRuntimeService,
  'readTerminalMailHold' | 'getTerminalOrchestrationCliTarget'
> &
  Partial<
    Pick<OrcaRuntimeService, 'readSleepingMailHold' | 'notifyMessageArrived' | 'getOrchestrationDb'>
  >

/** The receipt line for mail the delivery gate would hold right now; null when it would deliver.
 *  Never throws: the mail is already stored, so a failed read must not fail the send. */
export async function sendDeliveryHoldWarning(
  runtime: HoldRuntime,
  db: OrchestrationDb,
  recipient: string
): Promise<SendRecipientWarning | null> {
  try {
    return (await readDeliveryHoldWithWarning(runtime, db, recipient))?.warning ?? null
  } catch (error) {
    console.warn('[orchestration] delivery hold read failed', recipient, error)
    return null
  }
}

async function readDeliveryHoldWithWarning(
  runtime: HoldRuntime,
  db: OrchestrationDb,
  recipient: string
): Promise<{ hold: MailboxDeliveryHold; warning: SendRecipientWarning } | null> {
  if (recipient.startsWith('dispatch:')) {
    const dispatch = db.getDispatchContextById(recipient.slice('dispatch:'.length))
    // Mail to a Dispatch not running now follows its Task, not a terminal's note.
    if (dispatch?.status !== 'dispatched') {
      return null
    }
  }
  const hold =
    (await runtime.readSleepingMailHold?.(recipient)) ??
    (await readMailboxDeliveryHold(recipient, {
      chatSessionFor: (mailbox) => {
        const custody = structuredMailboxCustody(mailbox, db)
        return typeof custody === 'object' ? custody.sessionId : null
      },
      readChatAdmit: readStructuredMailAdmitFacts,
      readTerminalHold: (mailbox) => runtime.readTerminalMailHold(mailbox)
    }))
  const warning: SendRecipientWarning | null = hold
    ? {
        code: 'recipient_delivery_held',
        recipient,
        message: describeMailboxDeliveryHold(
          recipient,
          hold,
          // The receiver runs the command, so name the CLI its own terminal resolves.
          hold.kind === 'unverified'
            ? runtime.getTerminalOrchestrationCliTarget(hold.terminal).cliCommand
            : undefined
        )
      }
    : null
  return hold && warning ? { hold, warning } : null
}

/** A stored send's receipt with the hold line added, when the delivery gate would hold it. A message
 *  a waiting `check --wait` took is read by that call, so no hold applies to it. */
export async function withDeliveryHoldWarning<T>(
  sent: T,
  runtime: HoldRuntime,
  db: OrchestrationDb,
  recipient: string,
  takenByWaiter: boolean
): Promise<T | (T & { warnings: unknown[] })> {
  const result =
    takenByWaiter || isLifecycleRejection(sent) || isRecordedStatusNote(sent)
      ? null
      : await readDeliveryHoldWithWarning(runtime, db, recipient).catch((error) => {
          console.warn('[orchestration] delivery hold read failed', recipient, error)
          return null
        })
  if (!result || typeof sent !== 'object' || sent === null) {
    return sent
  }
  if (!(result.hold.kind === 'failed-turn' && result.hold.usageLimit?.state === 'scheduled')) {
    const msg =
      'message' in sent && typeof sent.message === 'object' && sent.message !== null
        ? sent.message
        : null
    const messageId = msg && 'id' in msg && typeof msg.id === 'string' ? msg.id : undefined
    armStrandedDispatchMailCheck(runtime, db, recipient, messageId)
  }
  const prior = 'warnings' in sent && Array.isArray(sent.warnings) ? sent.warnings : []
  return { ...sent, warnings: [...prior, result.warning] }
}

// A refused lifecycle message is stored as a status rejection the receipt already reports; it is not
// the sender's mail waiting to be read, so no hold advice applies.
function isLifecycleRejection(sent: unknown): boolean {
  return (
    typeof sent === 'object' &&
    sent !== null &&
    'lifecycle' in sent &&
    typeof sent.lifecycle === 'object' &&
    sent.lifecycle !== null &&
    'action' in sent.lifecycle &&
    sent.lifecycle.action === 'rejected'
  )
}

function isRecordedStatusNote(sent: unknown): boolean {
  return typeof sent === 'object' && sent !== null && 'recorded' in sent
}

/** A paired server's worker: this Orca sees only that the relay took the mail. */
export function relayedDeliveryUnknownWarning(recipient: string): SendRecipientWarning {
  return {
    code: 'recipient_delivery_unknown',
    recipient,
    message: `Accepted for relay to the server running ${recipient}; its delivery state is unknown here.`
  }
}

export function armStrandedDispatchMailCheck(
  runtime: HoldRuntime,
  db: OrchestrationDb,
  recipient: string,
  messageId?: string
): void {
  const readHold = async (cur: OrchestrationDb) => {
    const r = await readDeliveryHoldWithWarning(runtime, cur, recipient)
    const scheduledUsageLimit =
      r?.hold.kind === 'failed-turn' && r.hold.usageLimit?.state === 'scheduled'
    return r ? { description: r.warning.message, scheduledUsageLimit } : null
  }
  armStrandedDispatchMail(runtime, db, recipient, readHold, messageId)
}

export const armStrandedGroupMessages = (
  runtime: HoldRuntime,
  db: OrchestrationDb,
  messages: readonly { id: string; to_handle: string; delivery_contract?: string | null }[]
): void =>
  messages.forEach((m) => {
    if (m.delivery_contract === 'current_delivery') {
      armStrandedDispatchMailCheck(runtime, db, m.to_handle, m.id)
    }
  })

export const armRestoredHeldDispatchMail = (runtime: HoldRuntime, db: OrchestrationDb): void =>
  listActiveDispatchesWithUnreadMail(db).forEach(({ dispatchId, messageId }) =>
    armStrandedDispatchMailCheck(runtime, db, `dispatch:${dispatchId}`, messageId)
  )
