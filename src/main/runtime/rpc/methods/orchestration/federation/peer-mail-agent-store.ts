import type { z } from 'zod'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { PeerMailDeliverParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { resolveBareOrchestrationRecipient } from '../messaging/recipient-routing'
import { prepareSessionRecipient } from '../messaging/session-recipient'
import { refuseLegacyAttachedRecipient } from '../messaging/legacy-attachment-recipient-refusal'
import { admitQueuedTerminalDelivery } from '../messaging/send-delivery-admission'
import { recordPeerMailWorkerRecipient } from './peer-mail-worker-provenance'

const NOTHING_DELIVERED = { effectsApplied: false } as const

/** Stores peer mail for an agent that is no bot (or a reply to one) as this Orca's own mail, once.
 *  `landedAgain` reads whether a copy landed while the recipient was being prepared; `received`
 *  makes the answer for a stored copy from its mailbox and whether a waiter takes it. */
export async function storePeerMailForAgent<R>(
  runtime: OrcaRuntimeService,
  params: Pick<
    z.infer<typeof PeerMailDeliverParams>,
    | 'conversationId'
    | 'messageId'
    | 'senderLabel'
    | 'subject'
    | 'type'
    | 'priority'
    | 'threadId'
    | 'replyTo'
  > & {
    to: string
    body: string | undefined
    peerFingerprint: string
    /** The server this Orca dials that opened the conversation, for mail it pulled. */
    environmentId?: string
    senderSnapshot: string | undefined
    /** Whether the resolved recipient may take it; otherwise it is dropped with a warning. */
    admits?: (to: string) => boolean
    /** A reply coming home to this Orca's own asker keeps its routing. */
    keepLegacyAttachedRouting?: true
    /** Record provenance for a direct paired-server delivery. */
    captureWorkerRecipient?: { request: z.infer<typeof PeerMailDeliverParams> }
    onWorkerRecipient?: (dispatchId: string) => void
  },
  landedAgain: () => R | null | Promise<R | null>,
  received?: (to: string, takenByWaiter: boolean) => R | Promise<R>
): Promise<R | null> {
  const db = runtime.getOrchestrationDb()
  const { to } = params
  const terminalRecipient = await prepareSessionRecipient(runtime, to)
  // Read again after the wait: a copy of this delivery may have landed meanwhile.
  const landed = await landedAgain()
  if (landed) {
    return landed
  }
  const recipient = resolveBareOrchestrationRecipient({
    runtime,
    db,
    handle: to,
    terminalRecipient,
    ...(params.keepLegacyAttachedRouting ? { keepLegacyAttachedRouting: true } : {})
  })
  if (!recipient.ok) {
    throw new OrchestrationError(
      recipient.code,
      `${recipient.message} Nothing was delivered.`,
      NOTHING_DELIVERED
    )
  }
  if (params.admits && !params.admits(recipient.to) && !params.admits(to)) {
    console.warn(
      `[orchestration] Dropped ${params.messageId} for ${to}: it took no part in that conversation`
    )
    return null
  }
  // Its mailbox is its Dispatch, which only its Run home writes to. A reply coming home keeps
  // main's check: the live pane only.
  const byRetainedHandle = !params.keepLegacyAttachedRouting
  refuseLegacyAttachedRecipient(
    runtime,
    db,
    recipient.to,
    'Nothing was delivered.',
    byRetainedHandle
  )
  // Relayed replies coming home must not stall peer-mail-relay backoff on an unreadable terminal;
  // direct peerMailDeliver calls still refuse permanently unreadable terminals before insert.
  const messageType = params.type ?? 'status'
  const takenByWaiter = params.keepLegacyAttachedRouting
    ? runtime.hasMessageWaiterFor(recipient.to, messageType)
    : admitQueuedTerminalDelivery(runtime, db, recipient.to, messageType, false)
  const captureWorker = params.captureWorkerRecipient
  const stored = db.insertPeerMailMessage({
    conversationId: params.conversationId,
    peerFingerprint: params.peerFingerprint,
    ...(params.environmentId ? { environmentId: params.environmentId } : {}),
    remoteParty: null,
    ...(captureWorker
      ? {
          onFirstStore: () => {
            const dispatchId = recordPeerMailWorkerRecipient(
              runtime,
              params.messageId,
              to,
              params.peerFingerprint,
              captureWorker.request
            )
            if (dispatchId) {
              params.onWorkerRecipient?.(dispatchId)
            }
          }
        }
      : {}),
    message: {
      id: params.messageId,
      from: params.senderLabel,
      to: recipient.to,
      subject: params.subject,
      body: params.body,
      type: params.type,
      priority: params.priority,
      threadId: params.threadId,
      replyTo: params.replyTo,
      runId: recipient.runId,
      answerSenderSnapshot: params.senderSnapshot
    }
  })
  if (stored.duplicate) {
    const landed = await landedAgain()
    if (landed) {
      return landed
    }
  } else {
    runtime.notifyMessageArrived(stored.message.to_handle, stored.message.type)
  }
  return received ? received(recipient.to, takenByWaiter) : null
}
