import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { isDispatchMutationMessageType } from '../../../../../../shared/rpc-contract/orchestration/orchestration-params'
import { structuredMailboxCustody } from '../../../../orchestration/mailbox/routing/structured-session-mail-target'
import { readStructuredMailAdmitFacts } from '../../../../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host'
import {
  chatMailHold,
  describeImmediateDeliveryRefusal,
  describeMailboxDeliveryHold,
  describeUnreadableMailboxRefusal,
  isPermanentlyUnreadableHold,
  readMailboxDeliveryHold,
  type ImmediateDeliveryHold,
  type MailboxDeliveryHold,
  type PermanentlyUnreadableMailboxHold
} from '../../../../orchestration/mailbox/delivery-hold/mailbox-delivery-hold'
import { armStrandedDispatchMailIfHeld } from '../../../../orchestration/workers/reports/unread-worker-mail-bounce'
import { assertDispatchMailboxDeliverable, type SendRecipientWarning } from './recipient-routing'
import { followThroughWorkerReport, settledDispatchId } from './settled-worker-follow-through'

type DeliveryHoldRuntime = Pick<
  OrcaRuntimeService,
  'readTerminalMailHold' | 'getTerminalOrchestrationCliTarget'
> &
  Partial<
    Pick<
      OrcaRuntimeService,
      | 'readSleepingMailHold'
      | 'readTerminalMailboxOwnershipHold'
      | 'hasMessageWaiterFor'
      | 'notifyMessageArrived'
      | 'getOrchestrationDb'
    >
  >

/** The receipt line for mail the delivery gate would hold right now; null when it would deliver.
 *  Never throws: the mail is already stored, so a failed read must not fail the send. */
export async function sendDeliveryHoldWarning(
  runtime: DeliveryHoldRuntime,
  db: OrchestrationDb,
  recipient: string
): Promise<SendRecipientWarning | null> {
  try {
    const hold = await readDeliveryHold(runtime, db, recipient)
    return hold ? warningForHold(runtime, recipient, hold) : null
  } catch (error) {
    console.warn('[orchestration] delivery hold read failed', recipient, error)
    return null
  }
}

async function readDeliveryHold(
  runtime: DeliveryHoldRuntime,
  db: OrchestrationDb,
  recipient: string
): Promise<MailboxDeliveryHold | null> {
  if (recipient.startsWith('dispatch:')) {
    const dispatch = db.getDispatchContextById(recipient.slice('dispatch:'.length))
    // Mail to a Dispatch not running now follows its Task, not a terminal's note.
    if (dispatch?.status !== 'dispatched') {
      return null
    }
  }
  return (
    (await runtime.readSleepingMailHold?.(recipient)) ??
    (await readMailboxDeliveryHold(recipient, {
      chatSessionFor: (mailbox) => {
        const custody = structuredMailboxCustody(mailbox, db)
        return typeof custody === 'object' ? custody.sessionId : null
      },
      readChatAdmit: readStructuredMailAdmitFacts,
      readTerminalHold: (mailbox) => runtime.readTerminalMailHold(mailbox)
    }))
  )
}

function warningForHold(
  runtime: Pick<OrcaRuntimeService, 'getTerminalOrchestrationCliTarget'>,
  recipient: string,
  hold: MailboxDeliveryHold
): SendRecipientWarning {
  return {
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
}

/** A stored send's receipt with the hold line added, when the delivery gate would hold it. A message
 *  a waiting `check --wait` took is read by that call, so no hold applies to it. */
export async function withDeliveryHoldWarning<T>(
  sent: T,
  runtime: DeliveryHoldRuntime,
  db: OrchestrationDb,
  recipient: string,
  takenByWaiter: boolean
): Promise<T | (T & { warnings: unknown[] })> {
  let hold: MailboxDeliveryHold | null = null
  if (!takenByWaiter && !isLifecycleRejection(sent) && !isRecordedStatusNote(sent)) {
    try {
      hold = await readDeliveryHold(runtime, db, recipient)
    } catch (error) {
      console.warn('[orchestration] delivery hold read failed', recipient, error)
    }
  }
  if (!hold || typeof sent !== 'object' || sent === null) {
    return sent
  }
  const held = warningForHold(runtime, recipient, hold)
  armStrandedDispatchMailIfHeld(
    runtime,
    db,
    recipient,
    sent,
    hold.kind === 'failed-turn' && hold.usageLimit?.state === 'scheduled',
    async (currentDb) => {
      const current = await readDeliveryHold(runtime, currentDb, recipient)
      return current
        ? {
            description: warningForHold(runtime, recipient, current).message,
            scheduledUsageLimit:
              current.kind === 'failed-turn' && current.usageLimit?.state === 'scheduled'
          }
        : null
    }
  )
  const prior = 'warnings' in sent && Array.isArray(sent.warnings) ? sent.warnings : []
  return { ...sent, warnings: [...prior, held] }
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

/** Synchronously reads a permanently unreadable terminal ownership hold without scanning PTY text. */
export function readUnreadableTerminalMailboxHold(
  runtime: Pick<DeliveryHoldRuntime, 'readTerminalMailboxOwnershipHold' | 'readTerminalMailHold'>,
  db: OrchestrationDb,
  recipient: string
): PermanentlyUnreadableMailboxHold | null {
  if (recipient.startsWith('dispatch:')) {
    if (db.getDispatchContextById(recipient.slice('dispatch:'.length))?.status !== 'dispatched') {
      return null
    }
  }
  if (recipient.startsWith('run:') && db.getRun(recipient.slice('run:'.length))?.legacy === 1) {
    return null
  }
  if (typeof structuredMailboxCustody(recipient, db) === 'object') {
    return null
  }
  const hold = runtime.readTerminalMailboxOwnershipHold
    ? runtime.readTerminalMailboxOwnershipHold(recipient)
    : runtime.readTerminalMailHold(recipient)
  return isPermanentlyUnreadableHold(hold) ? hold : null
}

/** Refuses permanently unreadable terminal mailboxes (`unreachable`, `not-read`) before storing mail. */
export function refuseUnreadableTerminalMailbox(
  runtime: Pick<DeliveryHoldRuntime, 'readTerminalMailboxOwnershipHold' | 'readTerminalMailHold'>,
  db: OrchestrationDb,
  recipient: string,
  takenByWaiter: boolean,
  messageType?: string
): void {
  if (takenByWaiter || isDispatchMutationMessageType(messageType)) {
    return
  }
  const hold = readUnreadableTerminalMailboxHold(runtime, db, recipient)
  if (hold) {
    throw new OrchestrationError(
      'recipient_unreachable',
      describeUnreadableMailboxRefusal(recipient, hold),
      { effectsApplied: false, hold: hold.kind }
    )
  }
}

/** Returns a `recipient_unreachable` warning when a group member's terminal can never read `recipient`. */
export function unreadableGroupRecipientWarning(
  runtime: Pick<
    DeliveryHoldRuntime,
    'readTerminalMailboxOwnershipHold' | 'readTerminalMailHold' | 'hasMessageWaiterFor'
  >,
  db: OrchestrationDb,
  recipient: string,
  messageType?: string
): SendRecipientWarning | null {
  if (runtime.hasMessageWaiterFor?.(recipient, messageType ?? 'status')) {
    return null
  }
  const hold = readUnreadableTerminalMailboxHold(runtime, db, recipient)
  return hold
    ? {
        code: 'recipient_unreachable',
        recipient,
        message: describeUnreadableMailboxRefusal(recipient, hold)
      }
    : null
}

/** Pre-insert admission for point-to-point sends; returns whether a waiting `check --wait` takes it. */
export async function admitPointToPointDelivery(
  ctx: { runtime: OrcaRuntimeService; revalidateLegacyCoordinator?: () => string },
  to: string,
  params: { type?: string; delivery?: 'queue' | 'immediate' },
  federated: boolean,
  addressedDispatchId?: string
): Promise<boolean> {
  const { runtime, revalidateLegacyCoordinator } = ctx
  const db = runtime.getOrchestrationDb()
  const messageType = params.type ?? 'status'
  const takenByWaiter = runtime.hasMessageWaiterFor(to, messageType)
  if (federated) {
    return takenByWaiter
  }
  if (params.delivery !== 'immediate') {
    refuseUnreadableTerminalMailbox(runtime, db, to, takenByWaiter, messageType)
    return takenByWaiter
  }
  if (takenByWaiter) {
    return true
  }
  let awaited = false
  let hold: ImmediateDeliveryHold | null = runtime.readSleepingMailHold
    ? ((awaited = true), await runtime.readSleepingMailHold(to))
    : null
  if (!hold) {
    const custody = structuredMailboxCustody(to, db)
    if (typeof custody === 'object') {
      awaited = true
      const facts = await readStructuredMailAdmitFacts(custody.sessionId)
      hold = !facts
        ? { kind: 'unverified', terminal: to }
        : !facts.attached
          ? { kind: 'detached' }
          : (chatMailHold(facts) ?? (facts.turnRunning === false ? null : { kind: 'busy' }))
    } else {
      hold = runtime.readTerminalMailHold(to, { immediate: true })
    }
  }
  if (awaited) {
    revalidateLegacyCoordinator?.()
    if (addressedDispatchId) {
      assertDispatchMailboxDeliverable(runtime, db, addressedDispatchId)
    }
    if (runtime.hasMessageWaiterFor(to, messageType)) {
      return true
    }
  }
  if (hold) {
    const cli =
      hold.kind === 'unverified'
        ? runtime.getTerminalOrchestrationCliTarget(hold.terminal).cliCommand
        : undefined
    throw new OrchestrationError(
      isPermanentlyUnreadableHold(hold) ? 'recipient_unreachable' : 'recipient_busy',
      describeImmediateDeliveryRefusal(to, hold, cli),
      { effectsApplied: false, hold: hold.kind }
    )
  }
  return false
}

/** Finalizes a point-to-point receipt with report follow-through, delivery-hold warning, and publication completion. */
export function finishPointToPointReceipt(
  runtime: OrcaRuntimeService,
  to: string,
  sent: { receipt: unknown; finishPublication?: (receipt: unknown) => Promise<unknown> },
  takenByWaiter: boolean,
  federated: boolean,
  type?: string
): unknown {
  const db = runtime.getOrchestrationDb()
  followThroughWorkerReport(
    runtime,
    db,
    type === 'worker_done' ? settledDispatchId(sent.receipt) : undefined
  )
  const deliveryReceipt =
    federated || type === 'worker_done' || type === 'heartbeat'
      ? sent.receipt
      : withDeliveryHoldWarning(sent.receipt, runtime, db, to, takenByWaiter)
  return sent.finishPublication ? sent.finishPublication(deliveryReceipt) : deliveryReceipt
}
