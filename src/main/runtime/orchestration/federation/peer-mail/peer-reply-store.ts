import { BOT_ANSWER_CORRECTION } from '../../../rpc/methods/orchestration/messaging/bot-request-answer'
import type { z } from 'zod'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { PeerMailRelayPayload } from '../../../../../shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import { resolveBareOrchestrationRecipient } from '../../../rpc/methods/orchestration/messaging/recipient-routing'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { PeerMailConversationRow } from '../../db/federation/peer-mail-store'
import type { MessageRow } from '../../db/orchestration-records'
import { presentImportedPeerItem } from '../../mailbox/formatting/imported-peer-item-presentation'
import { getPublishedHostDescriptor } from '../../../hosts/platform-probe/host-descriptor'
import { peerMailLocalRecipient } from './peer-mail-delivery'
import {
  stripPeerMailSenderBotIdentity,
  type PeerMailSenderSnapshotOptions
} from './peer-mail-sender-snapshot'
import {
  botRequestNoticePayload,
  retireBotRequestNotice
} from '../../db/bot-requests/bot-request-outcomes'
import { settlePeerQuestionsOut } from './peer-questions-out'
import { assertPeerMailNotHome } from '../../../rpc/methods/orchestration/messaging/case-mail-home'

/** Stores a reply on a conversation this Orca opened, once; a replay finds the stored row. Pulled
 *  from a paired server, or returned by a paired computer whose agents this Orca's agents asked. */
export function storePeerReply(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  conversation: PeerMailConversationRow,
  messageId: string,
  payload: z.infer<typeof PeerMailRelayPayload>,
  options?: { verifiedHostId?: string | null; stripBotIdentity?: boolean }
): MessageRow | undefined {
  const handle = peerMailLocalRecipient(runtime, conversation)
  // Peer-mail replies come home to this Orca's own sender handle, never a terminal agent's id.
  const recipient = resolveBareOrchestrationRecipient({
    runtime,
    db,
    handle,
    keepLegacyAttachedRouting: true
  })
  // A reply comes home from a paired Orca; it may not land in a Home Chat under strict case mail.
  // A replay of one already stored is not a new delivery.
  if (!db.getMessageById(messageId)) {
    assertPeerMailNotHome(runtime, recipient.ok ? recipient.to : handle, true, db)
  }
  const sender = options?.stripBotIdentity
    ? stripPeerMailSenderBotIdentity(payload.sender)
    : payload.sender
  const runtimeId = typeof runtime.getRuntimeId === 'function' ? runtime.getRuntimeId() : undefined
  const snapshotOptions: PeerMailSenderSnapshotOptions = {
    ownInstallationId: runtimeId
      ? getPublishedHostDescriptor(runtimeId)?.installationId
      : undefined,
    verifiedHostId: options?.stripBotIdentity ? undefined : options?.verifiedHostId,
    teammate: options?.stripBotIdentity === true
  }
  const { from, body, ...carried } = presentImportedPeerItem(
    { kind: 'peer_mail', ...payload, sender },
    snapshotOptions
  )
  const mailbox = {
    to: recipient.ok ? recipient.to : handle,
    runId: recipient.ok ? recipient.runId : undefined
  }
  const stored = db.insertPeerMailMessage({
    conversationId: conversation.conversation_id,
    remoteParty: payload.fromAddress,
    message: {
      id: messageId,
      from,
      ...mailbox,
      subject: payload.subject,
      body,
      threadId: payload.threadId ?? undefined,
      replyTo: payload.replyTo,
      ...(payload.notice ? { payload: botRequestNoticePayload(payload.notice.requestId) } : {}),
      ...carried
    },
    // The reply and the question it settles commit together, so a replay finds both done.
    onFirstStore: () => {
      settlePeerQuestionsOut(db, conversation.conversation_id, payload)
      if (!payload.botAnswer || payload.notice || !payload.threadId) {
        return undefined
      }
      const { requestId, view } = payload.botAnswer
      if (payload.replyTo !== undefined && payload.replyTo !== requestId) {
        return undefined
      }
      const seen = retireBotRequestNotice(db, requestId, payload.threadId, {
        ...mailbox,
        conversationId: conversation.conversation_id
      })
      return seen
        ? {
            payload: JSON.stringify({
              requestId,
              botAnswer: { ...view, correction: BOT_ANSWER_CORRECTION }
            })
          }
        : undefined
    }
  })
  return stored.duplicate ? undefined : stored.message
}

/** Stores a reply pulled from a paired server once; a replay after a crash before the ack finds the
 *  stored row. One nothing here can read is dropped, so acknowledging keeps the server's queue moving. */
export function storePulledPeerReply(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  environmentId: string,
  item: { conversationId: string; messageId: string; payload: string },
  options?: { verifiedHostId?: string | null; stripBotIdentity?: boolean }
): MessageRow | undefined {
  const conversation = db.getPeerMailConversation(item.conversationId)
  const payload = PeerMailRelayPayload.safeParse(safeJson(item.payload))
  if (
    conversation?.role !== 'home' ||
    conversation.environment_id !== environmentId ||
    !payload.success
  ) {
    console.warn(`[orchestration] Dropped unreadable reply ${item.messageId} from ${environmentId}`)
    return undefined
  }
  return storePeerReply(runtime, db, conversation, item.messageId, payload.data, options)
}

function safeJson(value: string): unknown {
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}
