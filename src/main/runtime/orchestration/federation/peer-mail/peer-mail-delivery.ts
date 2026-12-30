import { BotFailureError } from '#shared/bots/core/bot-failure-copy'
import { createHash } from 'node:crypto'
import {
  ORCHESTRATION_PEER_BOT_MAIL_RUNTIME_CAPABILITY,
  ORCHESTRATION_PEER_CHAT_IMAGES_RUNTIME_CAPABILITY,
  ORCHESTRATION_PEER_MAIL_FILES_RUNTIME_CAPABILITY,
  ORCHESTRATION_PEER_MAIL_RUNTIME_CAPABILITY,
  ORCHESTRATION_PEER_MAIL_TYPES_RUNTIME_CAPABILITY,
  ORCHESTRATION_TEAMMATE_PEER_MAIL_RUNTIME_CAPABILITY
} from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import type {
  PeerMailMessageType,
  PeerMailRelayPayload,
  PeerMailSender
} from '../../../../../shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import { parseOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { botOfSession } from '../../../../bots/chats/bot-session-tabs'
import type { BotRequestAsker } from '../../../../../shared/bots/access/bot-acts-for'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import type { RuntimeBotsPart } from '../../../agent-session/runtime-bots-part'
import type { TerminalRecordsPart } from '../../../terminal/records/terminal-records-part'
import type { RuntimeHostPart } from '../../../construction/runtime-host-part'
import type { RuntimeOrchestrationPart } from '../../runtime-orchestration-part'
import type { AgentMailPart } from '../../mailbox/agent-mail-part'
import { getPublishedHostDescriptor } from '../../../hosts/platform-probe/host-descriptor'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { PeerMailConversationRow } from '../../db/federation/peer-mail-store'
import { generateId } from '../../db/generated-id'
import { OrchestrationError } from '../../orchestration-error'
import type { OrchestrationWorkerServer } from '../environment-transport'

export type PeerMailRuntime = {
  parts: {
    bots: Pick<RuntimeBotsPart, 'records'>
    records: Pick<TerminalRecordsPart, 'getTerminalHandleForPaneKey'>
    host: Pick<RuntimeHostPart, 'getRuntimeId' | 'readMachineName'>
    orchestration: Pick<
      RuntimeOrchestrationPart,
      'getOrchestrationDb' | 'resolveOrchestrationWorkerServer' | 'callOrchestrationWorkerServer'
    >
    mail: Pick<AgentMailPart, 'notifyMessageArrived' | 'orchestrationSenderNames'>
  }
}

const NOTHING_SENT = { effectsApplied: false } as const

/** Keep the RPC refusal and its display code together across a pairing. */
export function peerImageRefusal(
  reason:
    | 'groupRemoteImageChatUnavailable'
    | 'groupRemoteImageRejected'
    | 'groupRemoteImagePairingRequired',
  code = 'invalid_argument'
): OrchestrationError {
  const failure = new BotFailureError(reason)
  return new OrchestrationError(code, failure.message, { ...NOTHING_SENT, ...failure.data })
}

const RuntimeStatusCapabilities = lazyZodSchema(() =>
  z.object({ capabilities: z.array(z.string()).optional() })
)
const DELIVER_TIMEOUT_MS = 15_000
// An older server returns none; one this Orca cannot read is dropped, since the mail is already stored.
const PeerMailDeliverResult = lazyZodSchema(() =>
  z.object({ warnings: z.array(z.unknown()).max(8).optional() })
)
const ChatImageReceipt = lazyZodSchema(() =>
  z.object({
    message: z.object({ id: z.string(), to: z.string() }),
    admittedImages: z.object({ chat: z.string(), count: z.number().int().positive() })
  })
)
const PeerMailDeliveryHeld = lazyZodSchema(() =>
  z.object({
    code: z.literal('recipient_delivery_held'),
    recipient: z.string(),
    message: z.string().max(2000)
  })
)

/** "term_9f3c on Jinwoo's Mac": who sent it, and the Orca server it came from. */
export function peerMailSenderLabel(runtime: PeerMailRuntime, sender: string): string {
  return `${sender} on ${runtime.parts.host.readMachineName()}`
}

/** Who is sending, from this Orca's own records, for the receiving card; it grants nothing there. */
export function peerMailSender(runtime: PeerMailRuntime, address: string): PeerMailSender {
  const named = runtime.parts.mail.orchestrationSenderNames.sender(address)
  const sessionId = named.party.orcaSessionId ?? parseOrcaSessionAddress(address)
  const bot = sessionId ? botOfSession(runtime.parts.bots.records, sessionId) : null
  const hostId = getPublishedHostDescriptor(runtime.parts.host.getRuntimeId())?.installationId
  return {
    name: named.name,
    ...(named.agent ? { agent: named.agent } : {}),
    computer: runtime.parts.host.readMachineName(),
    ...(hostId ? { hostId } : {}),
    ...(bot ? { bot: { id: bot.id, name: bot.name, avatar: bot.avatar } } : {})
  }
}

/** A retried mutation reuses its message id, so the server stores the mail once. */
export function peerMailMessageId(
  mutation: { callerFingerprint: string; requestId: string } | undefined
): string {
  if (!mutation) {
    return generateId('msg')
  }
  const digest = createHash('sha256')
    .update(`${mutation.callerFingerprint}\0${mutation.requestId}`)
    .digest('hex')
  return `msg_${digest.slice(0, 12)}`
}

/** A shared agent's host takes peer mail from this computer only when it says so; an older one
 *  refuses every peer-mail call from a teammate. */
export function takesPeerMailFromHere(
  server: Pick<OrchestrationWorkerServer, 'sharedHost'>,
  capabilities: readonly string[] | undefined
): boolean {
  return (
    !server.sharedHost ||
    capabilities?.includes(ORCHESTRATION_TEAMMATE_PEER_MAIL_RUNTIME_CAPABILITY) === true
  )
}

/** Refuses before any effect when the server's Orca cannot receive mail or queue its replies. */
export async function requirePeerMailServer(
  runtime: PeerMailRuntime,
  selector: string,
  toBot = false,
  type?: z.infer<typeof PeerMailMessageType>
): Promise<OrchestrationWorkerServer & { takesFiles: boolean; takesChatImages: boolean }> {
  const server = await runtime.parts.orchestration.resolveOrchestrationWorkerServer(selector)
  const status = RuntimeStatusCapabilities.safeParse(
    await runtime.parts.orchestration.callOrchestrationWorkerServer(
      server.environmentId,
      'status.get',
      undefined,
      DELIVER_TIMEOUT_MS,
      undefined,
      { expectedEnvironmentPairingRevision: server.pairingRevision }
    )
  )
  if (status.success && !takesPeerMailFromHere(server, status.data.capabilities)) {
    throw new OrchestrationError(
      'server_mail_unsupported',
      `${server.name} is shared with you from a computer running an older Orca, which can't take mail from your agents. Ask its owner to update Orca, then send again. Nothing was sent.`,
      { ...NOTHING_SENT, server: server.name }
    )
  }
  if (
    !status.success ||
    !status.data.capabilities?.includes(ORCHESTRATION_PEER_MAIL_RUNTIME_CAPABILITY)
  ) {
    throw new OrchestrationError(
      'server_mail_unsupported',
      `Server ${server.name} runs an older Orca that cannot receive agent mail from another server. Update Orca on ${server.name}, then send again. Nothing was sent.`,
      { ...NOTHING_SENT, server: server.name }
    )
  }
  if (
    toBot &&
    !status.data.capabilities?.includes(ORCHESTRATION_PEER_BOT_MAIL_RUNTIME_CAPABILITY)
  ) {
    throw new OrchestrationError(
      'server_mail_unsupported',
      `Server ${server.name} runs an older Orca that cannot take questions or mail for its bots from another server. Update Orca on ${server.name}, then send again. Nothing was sent.`,
      { ...NOTHING_SENT, server: server.name }
    )
  }
  if (
    type &&
    type !== 'status' &&
    type !== 'handoff' &&
    !status.data.capabilities?.includes(ORCHESTRATION_PEER_MAIL_TYPES_RUNTIME_CAPABILITY) &&
    !(
      type === 'question' &&
      status.data.capabilities?.includes(ORCHESTRATION_PEER_BOT_MAIL_RUNTIME_CAPABILITY)
    )
  ) {
    throw new OrchestrationError(
      'server_mail_unsupported',
      `Server ${server.name} runs an older Orca that cannot receive --type ${type} agent mail. Nothing was sent. Update Orca on ${server.name}, or send it again as --type status, which it accepts.`,
      { ...NOTHING_SENT, server: server.name }
    )
  }
  const takesFiles =
    status.data.capabilities?.includes(ORCHESTRATION_PEER_MAIL_FILES_RUNTIME_CAPABILITY) === true
  const takesChatImages =
    !server.sharedHost &&
    status.data.capabilities.includes(ORCHESTRATION_PEER_CHAT_IMAGES_RUNTIME_CAPABILITY)
  return { ...server, takesFiles, takesChatImages }
}

/** Item mail and group questions pin every upload call to the pairing they checked. */
export function peerMailAttachments(
  orchestration: Pick<RuntimeOrchestrationPart, 'callOrchestrationWorkerServer'>,
  server: OrchestrationWorkerServer
) {
  const call = (method: string, params: unknown) =>
    orchestration.callOrchestrationWorkerServer(
      server.environmentId,
      method,
      params,
      30_000,
      undefined,
      { expectedEnvironmentPairingRevision: server.pairingRevision }
    )
  return {
    call,
    async upload(chat: string, name: string, buffer: Buffer) {
      const { uploadBufferWith } =
        await import('../../../../ipc/agent-attachments/agent-session-attachment-upload')
      return uploadBufferWith(call, chat, name, buffer)
    }
  }
}

/** The pairing credential the server knows this Orca by; a re-pair starts new conversations under it. */
export function peerMailPairing(server: OrchestrationWorkerServer): string {
  return server.homePeerFingerprint ?? server.peerFingerprint
}

/** Hands one message to the paired server; it stores it once and delivers it with its own mail code.
 *  Returns the server's delivery hold for the receipt, as a local send reports its own. */
export async function deliverPeerMail(
  runtime: PeerMailRuntime,
  server: OrchestrationWorkerServer,
  conversation: PeerMailConversationRow,
  message: {
    id: string
    to: string
    senderLabel: string
    subject: string
    body?: string
    type?: z.infer<typeof PeerMailMessageType>
    priority?: 'normal' | 'high' | 'urgent'
    threadId?: string
    replyTo?: string
    chat?: string
    homeOnceClosed?: true
    item?: string
    attachments?: readonly string[]
    sender: PeerMailSender
    askers?: readonly BotRequestAsker[]
    isFor?: readonly BotRequestAsker[]
  }
): Promise<z.infer<typeof PeerMailDeliveryHeld>[]> {
  const result = await runtime.parts.orchestration.callOrchestrationWorkerServer(
    server.environmentId,
    'orchestration.peerMailDeliver',
    {
      conversationId: conversation.conversation_id,
      messageId: message.id,
      to: message.to,
      senderLabel: message.senderLabel,
      subject: message.subject,
      ...(message.body !== undefined ? { body: message.body } : {}),
      ...(message.type ? { type: message.type } : {}),
      ...(message.priority ? { priority: message.priority } : {}),
      ...(message.threadId ? { threadId: message.threadId } : {}),
      ...(message.replyTo ? { replyTo: message.replyTo } : {}),
      ...(message.chat ? { chat: message.chat } : {}),
      ...(message.homeOnceClosed ? { homeOnceClosed: true } : {}),
      ...(message.item ? { item: message.item } : {}),
      ...(message.attachments?.length ? { attachments: message.attachments } : {}),
      sender: message.sender,
      ...(message.askers ? { askers: message.askers } : {}),
      ...(message.isFor ? { isFor: message.isFor } : {})
    },
    DELIVER_TIMEOUT_MS,
    undefined,
    { expectedEnvironmentPairingRevision: server.pairingRevision }
  )
  if (message.chat && message.attachments?.length && message.item === undefined) {
    const receipt = ChatImageReceipt.safeParse(result).data
    if (
      !receipt ||
      receipt.message.id !== message.id ||
      receipt.message.to !== message.to ||
      receipt.admittedImages.chat !== message.chat ||
      receipt.admittedImages.count !== message.attachments.length
    ) {
      throw new BotFailureError('groupRemoteImageReceiptMissing')
    }
  }
  const warnings = PeerMailDeliverResult.safeParse(result).data?.warnings ?? []
  return warnings.flatMap((warning) => PeerMailDeliveryHeld.safeParse(warning).data ?? [])
}

/** Queues one reply on a conversation a paired Orca opened here, for it to pull. It names the
 *  message it answers, which is how the opener settles that one ask and no other. */
export function queuePeerMailReply(
  db: OrchestrationDb,
  conversationId: string,
  messageId: string,
  reply: z.infer<typeof PeerMailRelayPayload> & { replyTo: string }
): void {
  db.relayQueue.enqueueFederationRelay({
    dispatchId: conversationId,
    direction: 'to_home',
    kind: 'peer_mail',
    messageId,
    payload: JSON.stringify(reply)
  })
}

/** A word to the opener about a request still open (its chat's agent never started for it):
 *  plain mail that names no request and no thread, so neither side reads it as an answer or as the
 *  notice that ends it; an older Orca stores it the same way. */
export function queuePeerMailNotice(
  db: OrchestrationDb,
  conversationId: string,
  messageId: string,
  notice: Pick<
    z.infer<typeof PeerMailRelayPayload>,
    'senderLabel' | 'fromAddress' | 'subject' | 'body' | 'sender'
  >
): void {
  const payload: z.infer<typeof PeerMailRelayPayload> = { ...notice, threadId: null }
  db.relayQueue.enqueueFederationRelay({
    dispatchId: conversationId,
    direction: 'to_home',
    kind: 'peer_mail',
    messageId,
    payload: JSON.stringify(payload)
  })
}

/** Where a pulled reply lands: the opener's current mailbox, following a terminal's remint by pane. */
export function peerMailLocalRecipient(
  runtime: PeerMailRuntime,
  conversation: PeerMailConversationRow
): string {
  const party = conversation.local_party ?? ''
  const reminted = conversation.local_pane_key
    ? runtime.parts.records.getTerminalHandleForPaneKey(conversation.local_pane_key)
    : null
  return reminted ?? party
}
