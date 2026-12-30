import { peerImageRefusal } from '../../../../orchestration/federation/peer-mail/peer-mail-delivery'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { MAX_PROMPT_BYTES } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import { botRequestRefusal } from '../../../../../bots/requests/bot-request-policy'
import { botChatTakingMail } from '../../bots/chats/chat-reach'
import { readGroupImages } from '../../../../../bots/groups/bot-group-attachments'
import { hasAttachmentStoreReference } from '../../../../../bots/chats/bot-attachment-images'
import {
  getAgentSessionAttachmentHolder,
  getAgentSessionAttachmentStore
} from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import type { z } from 'zod'
import type { PeerMailDeliverParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { routeBotMail } from '../messaging/bot-chat-address'
import { botAddressReach, receivingBot } from '../messaging/bot-recipient'
import type { BotShareCallerScope } from '../../../callers/rpc-caller-scope'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { pairedLabelComputer } from '../../../../../../shared/orchestration/mailbox/paired-sender-name'
import { readPeerMailAskers } from './peer-mail-askers'
import { agentMessageSenderName } from '../../../../../../shared/agent-session/journal/agent-session-message-source'

// Deliveries being admitted on this Orca, by message id.
const admitting = new Set<string>()

/** Peer mail that reaches a bot is admitted as this Orca's own bot mail is, for the owner and whoever
 *  else the sending turn acts for: a paired computer has full access here. A teammate's Orca, over
 *  the share of one bot, reaches only that bot, and its mail is that teammate's ask, in their Home.
 *  `{ to }` is mail for an agent that is no bot, stored as peer mail. */
export async function deliverPeerMailToBot(
  runtime: OrcaRuntimeService,
  params: z.infer<typeof PeerMailDeliverParams>,
  peerFingerprint: string,
  senderSnapshot: string | undefined,
  teammate: Pick<BotShareCallerScope, 'botId' | 'accountId'> | null,
  /** Mail a server this Orca dials queued for it: its conversation names that server, and
   *  `alsoOnAdmitted` commits with the request's admission. */
  pulled?: { environmentId: string; serverName: string; alsoOnAdmitted: () => void },
  uploadCaller?: string
): Promise<'delivered' | { to: string; body?: string }> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  // The label is no party here, so the request reads as the owner's own.
  const sender = {
    address: params.senderLabel,
    terminalHandle: null,
    paneKey: null,
    orcaSessionId: null
  }
  const images =
    params.item === undefined && params.attachments?.length ? params.attachments : undefined
  if (
    images &&
    (teammate ||
      pulled ||
      !uploadCaller ||
      params.type !== 'question' ||
      !params.chat ||
      !isOrcaSessionId(params.chat) ||
      params.homeOnceClosed ||
      params.replyTo !== undefined)
  ) {
    throw peerImageRefusal('groupRemoteImagePairingRequired')
  }
  const named = params.chat !== undefined || params.item !== undefined
  // A reply carries no type and is stored as a local reply is, never as a new request.
  const reply = params.type === undefined && !named
  const reach = (): boolean =>
    botAddressReach(runtime, db, params.to, sender, { fromPairedComputer: true }).kind !== 'none'
  if (teammate) {
    await requireSharedBot(runtime, db, params.to, sender, teammate.botId)
  }
  if (reply || (!named && !reach())) {
    return { to: params.to }
  }
  db.peerMail.assertPeerMailConversation(params.conversationId, peerFingerprint)
  const link = () => {
    db.peerMail.linkPeerMailMessage({
      conversationId: params.conversationId,
      peerFingerprint,
      messageId: params.messageId,
      senderLabel: params.senderLabel,
      ...(pulled ? { environmentId: pulled.environmentId } : {})
    })
    pulled?.alsoOnAdmitted()
  }
  // A retry while the first attempt is still admitted is refused, never answered for mail that may yet fail.
  if (admitting.has(params.messageId)) {
    throw new OrchestrationError(
      'delivery_in_progress',
      `This mail is still being delivered on ${runtime.parts.host.readMachineName()}; nothing more was applied.`,
      { effectsApplied: false, retryable: true }
    )
  }
  // Stored by an attempt that ended before linking it: a duplicate, never a second request.
  if (db.inbox.getMessageById(params.messageId)) {
    link()
    return 'delivered'
  }
  // A restart while a chat was made for it can leave its request held with no mail; nothing is in flight now.
  db.botRequests.releaseBotRequest(params.messageId)
  admitting.add(params.messageId)
  let settle: ((admitted: boolean) => Promise<void>) | undefined
  try {
    if (images) {
      settle = await holdPeerImages(runtime, params, images, uploadCaller!)
    }
    const routed = await routeBotMail(
      { runtime, orchestrationCaller: undefined, recordMutationReceipt: undefined },
      {
        params: {
          subject: params.subject,
          body: params.body,
          type: params.type,
          priority: params.priority,
          threadId: params.threadId,
          chat: params.chat,
          item: params.item
        },
        homeOnceClosed: params.homeOnceClosed,
        ...(images ? { images } : { attachments: params.attachments }),
        from: params.senderLabel,
        to: params.to,
        sender,
        routing: { run: undefined },
        messageId: params.messageId,
        senderSnapshot,
        carriedAskers: readPeerMailAskers(params.askers ?? []),
        carriedIsFor: readPeerMailAskers(params.isFor ?? []),
        ...(teammate ? { teammate: { accountId: teammate.accountId } } : {}),
        // Who it is from, either side of the pairing: a server this computer pulls from by this
        // computer's catalog name for it, a client by its Orca's name for itself. It grants nothing here.
        pairedSender: {
          computer: pulled
            ? pulled.serverName
            : (agentMessageSenderName(params.sender?.computer) ??
              pairedLabelComputer(params.senderLabel) ??
              ''),
          botName: agentMessageSenderName(params.sender?.bot?.name),
          // `send --on` leaves the asking chat no card, unlike `send --on-client`, whose ask is pulled.
          ...(pulled ? {} : { cardless: true })
        },
        // Its reply and any notice go back over this conversation, linked before the bot is woken.
        onAdmitted: link
      }
    )
    if (!('receipt' in routed)) {
      if (images) {
        throw peerImageRefusal('groupRemoteImageChatUnavailable')
      }
      return routed
    }
    link()
    return 'delivered'
  } finally {
    try {
      // A wake-up or receipt can fail after COMMIT. Keep the claim whenever mail landed.
      if (settle) {
        await settle(
          !!db.inbox.getMessageById(params.messageId) ||
            !!db.peerMail.getPeerMailMessage(params.messageId)
        )
      }
    } finally {
      admitting.delete(params.messageId)
    }
  }
}

async function holdPeerImages(
  runtime: OrcaRuntimeService,
  params: z.infer<typeof PeerMailDeliverParams>,
  paths: readonly string[],
  callerKey: string
): Promise<(admitted: boolean) => Promise<void>> {
  const chat = params.chat!
  const bot = runtime.parts.bots.records.list().find((entry) => params.to === `bot:${entry.id}`)
  if (!bot || (await botChatTakingMail(runtime, bot, chat))?.sessionId !== chat) {
    throw peerImageRefusal('groupRemoteImageChatUnavailable', 'bot_chat_not_found')
  }
  const refusal = botRequestRefusal({
    enabled: runtime.parts.bots.records.enabled(),
    target: bot,
    senderBotId: null,
    toOtherChat: true,
    type: params.type
  })
  if (refusal) {
    throw new OrchestrationError(refusal.code, refusal.message)
  }
  const store = getAgentSessionAttachmentStore()
  const hold = getAgentSessionAttachmentHolder()
  // Leave room for the formatted request, provenance and the image blocks, never just a pointer.
  if (
    !store ||
    !hold ||
    hasAttachmentStoreReference(params.body ?? '') ||
    Buffer.byteLength(JSON.stringify(params)) > MAX_PROMPT_BYTES / 2 ||
    paths.some((path) => !store.uploadedBy(path, chat, callerKey))
  ) {
    throw peerImageRefusal('groupRemoteImageRejected')
  }
  try {
    await readGroupImages(store, paths)
    return await hold(chat, {
      kind: 'message',
      role: 'user',
      blocks: paths.map((path) => ({ type: 'image-ref', path }))
    })
  } catch {
    throw peerImageRefusal('groupRemoteImageRejected')
  }
}

/** A teammate's mail reaches the bot shared with them, one of its chats, or the Run one coordinates. */
async function requireSharedBot(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  to: string,
  sender: Parameters<typeof botAddressReach>[3],
  botId: string
): Promise<void> {
  const reached = await receivingBot(
    runtime,
    botAddressReach(runtime, db, to, sender, { fromPairedComputer: true }),
    to
  ).catch(() => null)
  if (reached?.bot.id !== botId) {
    throw new OrchestrationError(
      'bot_not_shared',
      `Only the agent shared with you on ${runtime.parts.host.readMachineName()} takes mail from your agents, and ${to} is not it. Nothing was delivered.`,
      { effectsApplied: false }
    )
  }
}
