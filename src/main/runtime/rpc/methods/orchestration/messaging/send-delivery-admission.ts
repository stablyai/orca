import type { FinishPublication } from './sent-session-request-recovery'
import type { OrchestrationSendResult } from '#shared/orchestration/mailbox/orchestration-send-result'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { AgentMailPart } from '../../../../orchestration/mailbox/agent-mail-part'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { isDispatchMutationMessageType } from '../../../../../../shared/rpc-contract/orchestration/orchestration-params'
import { structuredMailboxCustody } from '../../../../orchestration/mailbox/routing/structured-session-mail-target'
import { readStructuredMailAdmitFacts } from '../../../../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host'
import {
  chatMailHold,
  describeImmediateDeliveryRefusal,
  describeUnreadableMailboxRefusal,
  isPermanentlyUnreadableHold,
  type ImmediateDeliveryHold,
  type PermanentlyUnreadableMailboxHold
} from '../../../../orchestration/mailbox/delivery-hold/mailbox-delivery-hold'
import { assertDispatchMailboxDeliverable, type SendRecipientWarning } from './recipient-routing'
import { unreadDispatchRefusal } from './unread-dispatch-refusal'
import { withDeliveryHoldWarning } from './send-delivery-hold'
import { followThroughWorkerReport, settledDispatchId } from './settled-worker-follow-through'

function readUnreadableHold(
  mail: Pick<AgentMailPart, 'readTerminalMailHold'>,
  db: OrchestrationDb,
  to: string
): PermanentlyUnreadableMailboxHold | null {
  if (
    (to.startsWith('dispatch:') &&
      db.dispatches.getDispatchContextById(to.slice(9))?.status !== 'dispatched') ||
    (to.startsWith('run:') && db.runs.getRun(to.slice(4))?.legacy === 1) ||
    typeof structuredMailboxCustody(to, db) === 'object'
  ) {
    return null
  }
  const h = mail.readTerminalMailHold(to, { ownershipOnly: true })
  return isPermanentlyUnreadableHold(h) ? h : null
}

/** Synchronously checks waiter and refuses permanently unreadable terminal mailboxes before storing mail. */
export function admitQueuedTerminalDelivery(
  mail: Pick<AgentMailPart, 'hasMessageWaiterFor' | 'readTerminalMailHold'>,
  db: OrchestrationDb,
  to: string,
  type: string,
  federated: boolean
): boolean {
  const taken = mail.hasMessageWaiterFor(to, type)
  const h =
    !federated && !taken && !isDispatchMutationMessageType(type)
      ? readUnreadableHold(mail, db, to)
      : null
  if (h) {
    throw new OrchestrationError('recipient_unreachable', describeUnreadableMailboxRefusal(to, h), {
      effectsApplied: false,
      hold: h.kind
    })
  }
  return taken
}

export function filterReadableGroupRecipients<T extends { to: string; runId?: string }>(
  ctx: {
    mail: Pick<AgentMailPart, 'hasMessageWaiterFor' | 'readTerminalMailHold'>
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
    const closing = ctx.db.inbox.closingChat(r.to)
    if (closing) {
      ctx.warnings.push({
        code: 'recipient_unreachable',
        recipient: r.to,
        message: `This chat is moving to ${closing.label}. No message was sent.`
      })
      return false
    }
    const dispatch = r.to.startsWith('dispatch:')
      ? ctx.db.dispatches.getDispatchContextById(r.to.slice(9))
      : undefined
    const unread = dispatch ? unreadDispatchRefusal(ctx.db, dispatch) : null
    if (unread) {
      ctx.warnings.push({ code: 'recipient_unreachable', recipient: r.to, message: unread })
      return false
    }
    const h = ctx.mail.hasMessageWaiterFor(r.to, ctx.messageType ?? 'status')
      ? null
      : readUnreadableHold(ctx.mail, ctx.db, r.to)
    if (h) {
      ctx.warnings.push({
        code: 'recipient_unreachable',
        recipient: r.to,
        message: describeUnreadableMailboxRefusal(r.to, h)
      })
      return false
    }
    return true
  })
}

export function assertGroupRecipientsReachable(warnings: readonly SendRecipientWarning[]): void {
  const bad = warnings.filter((w) => w.code === 'recipient_unreachable')
  if (bad.length > 0) {
    throw new OrchestrationError('recipient_unreachable', bad.map((w) => w.message).join(' '), {
      effectsApplied: false
    })
  }
}

/** Async live-only admission for `--delivery immediate`; caller re-asserts dispatch state synchronously before insert. */
export async function admitImmediateDispatchDelivery(
  ctx: { runtime: OrcaRuntimeService; revalidateLegacyCoordinator?: () => string },
  to: string,
  type: string,
  dispatchId?: string
): Promise<boolean> {
  const { runtime, revalidateLegacyCoordinator } = ctx
  const db = runtime.parts.orchestration.getOrchestrationDb()
  if (runtime.parts.mail.hasMessageWaiterFor(to, type)) {
    return true
  }
  let hold: ImmediateDeliveryHold | null = await runtime.parts.resume.readSleepingMailHold(to)
  if (!hold) {
    const custody = structuredMailboxCustody(to, db)
    if (typeof custody === 'object') {
      const facts = await readStructuredMailAdmitFacts(custody.sessionId)
      hold = !facts
        ? { kind: 'unreadable-chat' }
        : !facts.attached
          ? { kind: 'detached' }
          : (chatMailHold(facts) ?? (facts.turnRunning === false ? null : { kind: 'busy' }))
    } else {
      hold = runtime.parts.mail.readTerminalMailHold(to, { immediate: true })
    }
  }
  revalidateLegacyCoordinator?.()
  if (dispatchId) {
    assertDispatchMailboxDeliverable(runtime, db, dispatchId)
  }
  if (runtime.parts.mail.hasMessageWaiterFor(to, type)) {
    return true
  }
  if (!hold) {
    return false
  }
  const code = isPermanentlyUnreadableHold(hold) ? 'recipient_unreachable' : 'recipient_busy'
  const msg = describeImmediateDeliveryRefusal(to, hold)
  throw new OrchestrationError(code, msg, { effectsApplied: false, hold: hold.kind })
}

export function admitPointToPointDelivery(
  ctx: { runtime: OrcaRuntimeService; revalidateLegacyCoordinator?: () => string },
  to: string,
  params: { type?: string; delivery?: 'queue' | 'immediate' },
  federated: boolean,
  dispatchId?: string
): boolean | Promise<boolean> {
  const type = params.type ?? 'status'
  const { runtime } = ctx
  return !federated && params.delivery === 'immediate'
    ? admitImmediateDispatchDelivery(ctx, to, type, dispatchId)
    : admitQueuedTerminalDelivery(
        runtime.parts.mail,
        runtime.parts.orchestration.getOrchestrationDb(),
        to,
        type,
        federated
      )
}

export function finishPointToPointReceipt(
  runtime: OrcaRuntimeService,
  to: string,
  sent: { receipt: OrchestrationSendResult; finishPublication?: FinishPublication },
  takenByWaiter: boolean,
  federated: boolean,
  type?: string
): OrchestrationSendResult | Promise<OrchestrationSendResult> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const settled = type === 'worker_done' ? settledDispatchId(sent.receipt) : undefined
  followThroughWorkerReport(runtime, db, settled)
  const skip = federated || type === 'worker_done' || type === 'heartbeat'
  const receipt = skip
    ? sent.receipt
    : withDeliveryHoldWarning(sent.receipt, runtime, db, to, takenByWaiter)
  return sent.finishPublication ? sent.finishPublication(receipt) : receipt
}
