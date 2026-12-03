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
import {
  armStrandedDispatchMail,
  listActiveDispatchesWithUnreadMail
} from '../../../../orchestration/workers/reports/unread-worker-mail-bounce'
import { assertDispatchMailboxDeliverable, type SendRecipientWarning } from './recipient-routing'
import { followThroughWorkerReport, settledDispatchId } from './settled-worker-follow-through'

type DeliveryHoldRuntime = Pick<
  OrcaRuntimeService,
  'readTerminalMailHold' | 'getTerminalOrchestrationCliTarget'
> &
  Partial<
    Pick<
      OrcaRuntimeService,
      'readSleepingMailHold' | 'hasMessageWaiterFor' | 'notifyMessageArrived' | 'getOrchestrationDb'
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

const isScheduledUsageLimit = (hold: MailboxDeliveryHold): boolean =>
  hold.kind === 'failed-turn' && hold.usageLimit?.state === 'scheduled'

/** A stored send's receipt with the hold line added, when the delivery gate would hold it. A message
 *  a waiting `check --wait` took is read by that call, so no hold applies to it. */
export async function withDeliveryHoldWarning<T>(
  sent: T,
  runtime: DeliveryHoldRuntime,
  db: OrchestrationDb,
  recipient: string,
  takenByWaiter: boolean
): Promise<T | (T & { warnings: unknown[] })> {
  const hold =
    takenByWaiter || isLifecycleRejection(sent) || isRecordedStatusNote(sent)
      ? null
      : await readDeliveryHold(runtime, db, recipient).catch((error) => {
          console.warn('[orchestration] delivery hold read failed', recipient, error)
          return null
        })
  if (!hold || typeof sent !== 'object' || sent === null) {
    return sent
  }
  if (!isScheduledUsageLimit(hold)) {
    armStrandedDispatchMailCheck(runtime, db, recipient)
  }
  const prior = 'warnings' in sent && Array.isArray(sent.warnings) ? sent.warnings : []
  return { ...sent, warnings: [...prior, warningForHold(runtime, recipient, hold)] }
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

export function armStrandedDispatchMailCheck(
  runtime: DeliveryHoldRuntime,
  db: OrchestrationDb,
  recipient: string
): void {
  armStrandedDispatchMail(runtime, db, recipient, async (currentDb) => {
    const hold = await readDeliveryHold(runtime, currentDb, recipient)
    return hold
      ? {
          description: warningForHold(runtime, recipient, hold).message,
          scheduledUsageLimit: isScheduledUsageLimit(hold)
        }
      : null
  })
}

export const armRestoredHeldDispatchMail = (
  runtime: DeliveryHoldRuntime,
  db: OrchestrationDb
): void => {
  for (const id of listActiveDispatchesWithUnreadMail(db)) {
    armStrandedDispatchMailCheck(runtime, db, `dispatch:${id}`)
  }
}

/** A paired server's worker: this Orca sees only that the relay took the mail. */
export function relayedDeliveryUnknownWarning(recipient: string): SendRecipientWarning {
  return {
    code: 'recipient_delivery_unknown',
    recipient,
    message: `Accepted for relay to the server running ${recipient}; its delivery state is unknown here.`
  }
}

export function readUnreadableTerminalMailboxHold(
  runtime: Pick<DeliveryHoldRuntime, 'readTerminalMailHold'>,
  db: OrchestrationDb,
  recipient: string
): PermanentlyUnreadableMailboxHold | null {
  const skip =
    (recipient.startsWith('dispatch:') &&
      db.getDispatchContextById(recipient.slice(9))?.status !== 'dispatched') ||
    (recipient.startsWith('run:') && db.getRun(recipient.slice(4))?.legacy === 1) ||
    typeof structuredMailboxCustody(recipient, db) === 'object'
  if (skip) {
    return null
  }
  const hold = runtime.readTerminalMailHold(recipient, { ownershipOnly: true })
  return isPermanentlyUnreadableHold(hold) ? hold : null
}

export function admitQueuedTerminalDelivery(
  runtime: Pick<OrcaRuntimeService, 'hasMessageWaiterFor' | 'readTerminalMailHold'>,
  db: OrchestrationDb,
  recipient: string,
  messageType: string,
  federated: boolean
): boolean {
  const taken = runtime.hasMessageWaiterFor(recipient, messageType)
  const hold =
    !federated && !taken && !isDispatchMutationMessageType(messageType)
      ? readUnreadableTerminalMailboxHold(runtime, db, recipient)
      : null
  if (hold) {
    throw new OrchestrationError(
      'recipient_unreachable',
      describeUnreadableMailboxRefusal(recipient, hold),
      {
        effectsApplied: false,
        hold: hold.kind
      }
    )
  }
  return taken
}

export function filterReadableGroupRecipients<T extends { to: string; runId?: string }>(
  ctx: {
    runtime: Pick<DeliveryHoldRuntime, 'readTerminalMailHold' | 'hasMessageWaiterFor'>
    db: OrchestrationDb
    senderMailboxKey?: string
    warnings: SendRecipientWarning[]
    messageType?: string
  },
  recipients: readonly T[]
): T[] {
  const seen = new Set<string>()
  return recipients.filter((r) => {
    const key = `${r.runId ?? ''}\u0000${r.to}`
    if (key === ctx.senderMailboxKey || seen.has(key)) {
      return false
    }
    seen.add(key)
    const hold = ctx.runtime.hasMessageWaiterFor?.(r.to, ctx.messageType ?? 'status')
      ? null
      : readUnreadableTerminalMailboxHold(ctx.runtime, ctx.db, r.to)
    if (!hold) {
      return true
    }
    ctx.warnings.push({
      code: 'recipient_unreachable',
      recipient: r.to,
      message: describeUnreadableMailboxRefusal(r.to, hold)
    })
    return false
  })
}

export const assertGroupRecipientsReachable = (warnings: readonly SendRecipientWarning[]): void => {
  const bad = warnings.filter((w) => w.code === 'recipient_unreachable')
  if (bad.length > 0) {
    throw new OrchestrationError('recipient_unreachable', bad.map((w) => w.message).join(' '), {
      effectsApplied: false
    })
  }
}

export async function admitImmediateDispatchDelivery(
  ctx: { runtime: OrcaRuntimeService; revalidateLegacyCoordinator?: () => string },
  to: string,
  messageType: string,
  addressedDispatchId?: string
): Promise<boolean> {
  const { runtime, revalidateLegacyCoordinator } = ctx
  const db = runtime.getOrchestrationDb()
  if (runtime.hasMessageWaiterFor(to, messageType)) {
    return true
  }
  let awaited = Boolean(runtime.readSleepingMailHold)
  let hold: ImmediateDeliveryHold | null = runtime.readSleepingMailHold
    ? await runtime.readSleepingMailHold(to)
    : null
  if (!hold) {
    const custody = structuredMailboxCustody(to, db)
    if (typeof custody === 'object') {
      awaited = true
      const facts = await readStructuredMailAdmitFacts(custody.sessionId)
      hold = !facts
        ? { kind: 'unreadable-chat' }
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
  if (!hold) {
    return false
  }
  const code = isPermanentlyUnreadableHold(hold) ? 'recipient_unreachable' : 'recipient_busy'
  throw new OrchestrationError(code, describeImmediateDeliveryRefusal(to, hold), {
    effectsApplied: false,
    hold: hold.kind
  })
}

export function finishPointToPointReceipt(
  runtime: OrcaRuntimeService,
  to: string,
  sent: { receipt: unknown; finishPublication?: (receipt: unknown) => Promise<unknown> },
  takenByWaiter: boolean,
  federated: boolean,
  type?: string
): unknown {
  const db = runtime.getOrchestrationDb()
  const settled = type === 'worker_done' ? settledDispatchId(sent.receipt) : undefined
  followThroughWorkerReport(runtime, db, settled)
  const receipt =
    federated || type === 'worker_done' || type === 'heartbeat'
      ? sent.receipt
      : withDeliveryHoldWarning(sent.receipt, runtime, db, to, takenByWaiter)
  return sent.finishPublication ? sent.finishPublication(receipt) : receipt
}
