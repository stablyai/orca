import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationEntryCaller } from '../../../../orchestration/addressing/orchestration-caller-identity'
import type { PeerMailMessageRow } from '../../../../orchestration/db/federation/peer-mail-store'
import type { MessageRow } from '../../../../orchestration/db/orchestration-records'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import {
  deliverPeerMail,
  peerMailMessageId,
  peerMailPairing,
  peerMailSender,
  peerMailSenderLabel,
  queuePeerMailReply,
  requirePeerMailServer
} from '../../../../orchestration/federation/peer-mail/peer-mail-delivery'
import { notifyPeerMailQueued } from '../../../../orchestration/federation/peer-mail/peer-mail-waiters'
import { recordReceiptBeforeNudge } from './mutation-replay-nudge'
import { botAnswerOf } from './bot-request-answer'
import { runLifecycleWriteTransaction } from '../../../../orchestration/db/lifecycle-write-transaction-runner'
import { clientEnvironmentParts } from '../../../../orchestration/federation/client-asks/client-ask-environment'
import { clientReplyConversation } from '../../../../orchestration/federation/client-asks/client-reply-conversation'
import { queueClientItem } from '../../../../orchestration/federation/client-asks/client-ask-queue'
import type { ClientReplyPayload } from '../../../../../../shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import type { z } from 'zod'
import { replySubject } from '../../../../../../shared/orchestration/mailbox/reply-subject'

const NOTHING_SENT = { effectsApplied: false } as const

/** Queues a reply for the paired Orca that asked, recording the answer it is; run inside a write. */
export function queueReplyToPeer(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  original: MessageRow,
  reply: { conversationId: string; id: string; from: string; body: string; finalText?: true }
): void {
  // Refuses a group room's second answer, before anything is queued.
  const { botAnswer } = botAnswerOf(db, original)
  queuePeerMailReply(db, reply.conversationId, reply.id, {
    senderLabel: peerMailSenderLabel(runtime, reply.from),
    fromAddress: reply.from,
    subject: replySubject(original.subject),
    body: reply.body,
    threadId: original.thread_id ?? original.id,
    replyTo: original.id,
    sender: peerMailSender(runtime, reply.from),
    ...(botAnswer
      ? {
          botAnswer: reply.finalText
            ? { ...botAnswer, view: { ...botAnswer.view, finalText: 'true' } }
            : botAnswer
        }
      : {})
  })
}

/** A reply to mail that came from another Orca goes back over that mail's conversation. */
export async function replyOverPeerMail(args: {
  runtime: OrcaRuntimeService
  original: MessageRow
  route: PeerMailMessageRow
  params: { body: string; from?: string; on?: string }
  orchestrationCaller: OrchestrationEntryCaller | undefined
  orchestrationMutation: { callerFingerprint: string; requestId: string } | undefined
  recordMutationReceipt: ((receipt: unknown) => void) | undefined
}): Promise<unknown> {
  const { runtime, original, route, params } = args
  const db = runtime.getOrchestrationDb()
  const conversation = db.peerMail.getPeerMailConversation(route.conversation_id)
  if (!conversation) {
    throw new OrchestrationError(
      'request_mismatch',
      `The conversation ${original.id} came on is gone from this Orca. No reply was sent.`,
      NOTHING_SENT
    )
  }
  const replier = args.orchestrationCaller?.address ?? params.from ?? original.to_handle
  const id = peerMailMessageId(args.orchestrationMutation)
  const subject = replySubject(original.subject)
  const threadId = original.thread_id ?? original.id
  const senderLabel = peerMailSenderLabel(runtime, replier)

  if (params.on !== undefined) {
    throw new OrchestrationError(
      'request_mismatch',
      `${original.id} came from ${original.from_handle}; its reply goes back there by itself. Drop --on. No reply was sent.`,
      NOTHING_SENT
    )
  }

  if (conversation.role === 'peer') {
    // The answer's record and its queued reply commit together.
    runLifecycleWriteTransaction(db.db, 'peer_reply_with_answer', () => {
      queueReplyToPeer(runtime, db, original, {
        conversationId: conversation.conversation_id,
        id,
        from: replier,
        body: params.body
      })
      db.inbox.markAsRead([original.id], { kind: 'reply' })
    })
    return recordReceiptBeforeNudge(
      args.recordMutationReceipt,
      { message: { id, subject }, to: original.from_handle },
      () => notifyPeerMailQueued(db.db),
      { kind: 'messages', targets: [] }
    )
  }

  const environmentId = conversation.environment_id ?? ''
  if (!route.remote_party) {
    throw new OrchestrationError(
      'request_mismatch',
      `${original.id} does not say who sent it. No reply was sent.`,
      NOTHING_SENT
    )
  }
  const clientParts = clientEnvironmentParts(environmentId)
  if (clientParts !== null) {
    const current = clientReplyConversation(runtime, conversation, clientParts)
    // A paired computer pulls it as it pulls asks, and gives it to its agent with no consent step.
    queueClientItem(db, {
      conversationId: current.conversation_id,
      messageId: id,
      kind: 'client_reply',
      payload: {
        senderLabel,
        to: route.remote_party,
        subject,
        body: params.body,
        threadId,
        replyTo: original.id,
        sender: peerMailSender(runtime, replier)
      } satisfies z.infer<typeof ClientReplyPayload>
    })
    db.inbox.markAsRead([original.id], { kind: 'reply' })
    return recordReceiptBeforeNudge(
      args.recordMutationReceipt,
      { message: { id, subject }, to: original.from_handle },
      () => notifyPeerMailQueued(db.db),
      { kind: 'messages', targets: [] }
    )
  }
  const server = await requirePeerMailServer(runtime, environmentId)
  // After a re-pair the server no longer knows the old conversation; continue it under the new pairing.
  const current = db.peerMail.openHomePeerMailConversation({
    environmentId,
    peerFingerprint: peerMailPairing(server),
    localParty: conversation.local_party ?? '',
    localPaneKey: conversation.local_pane_key
  })
  const held = await deliverPeerMail(runtime, server, current, {
    id,
    to: route.remote_party,
    senderLabel,
    subject,
    body: params.body,
    threadId,
    replyTo: original.id,
    sender: peerMailSender(runtime, replier)
  })
  db.inbox.markAsRead([original.id], { kind: 'reply' })
  return recordReceiptBeforeNudge(
    args.recordMutationReceipt,
    {
      message: { id, subject },
      to: original.from_handle,
      server: server.name,
      ...(held.length > 0 ? { warnings: held } : {})
    },
    () => runtime.ensureOrchestrationPeerMailRelay(server.environmentId),
    { kind: 'federation', environmentId: server.environmentId }
  )
}
