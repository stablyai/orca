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
import type { BotRequestPerson } from '#shared/bots/access/bot-acts-for'
import { botShareAskerOf } from '#shared/bots/chats/bot-home-of'
import { botHomeOfChat } from '../../../../../bots/access/bot-conversation-acts-for'
import type { BotNewChatReceipt } from '#shared/orchestration/mailbox/orchestration-send-result'
import { parseOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { sendNewChatLaunchArgumentError } from '#shared/rpc-contract/orchestration/orchestration-params'
import { agentMessageSenderName } from '../../../../../../shared/agent-session/journal/agent-session-message-source'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { readAgentSessionRecordStore } from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'

// Deliveries being admitted on this Orca, by message id.
const admitting = new Set<string>()

type MailingTeammate = Pick<BotShareCallerScope, 'botId' | 'accountId' | 'member'>

/** Reconstructs the `newChat` receipt for a stored `--chat new` bot mail on retry or replay. */
export async function readNewChatReceiptForMessage(
  runtime: OrcaRuntimeService,
  stored: { to_handle: string } | null | undefined,
  chat: string | undefined
): Promise<BotNewChatReceipt | undefined> {
  if (chat !== 'new' || !stored) {
    return undefined
  }
  const sessionId = parseOrcaSessionAddress(stored.to_handle)
  if (!sessionId) {
    return undefined
  }
  const record =
    getStructuredAgentSessionHost()?.deps?.store?.getRecord?.(sessionId) ??
    readAgentSessionRecordStore()?.getRecord?.(sessionId) ??
    (await runtime.parts.host?.openAgentSessionRecordStore?.().catch(() => null))?.getRecord?.(
      sessionId
    )
  if (!record) {
    return undefined
  }
  return {
    chatId: sessionId,
    agent: record.provider,
    ...(record.options?.model ? { model: record.options.model } : {}),
    ...(record.options?.effort ? { effort: record.options.effort } : {})
  }
}

/** Whom a teammate's mail is for: them, though an agent of theirs wrote it. */
export function teammateMailAsker(
  runtime: OrcaRuntimeService,
  { botId, accountId }: MailingTeammate
): BotRequestPerson {
  const bot = runtime.parts.bots.records.list().find((entry) => entry.id === botId)
  return { ...botShareAskerOf(bot ?? {}, accountId), relayed: true, asked: true }
}

/** Peer mail that reaches a bot is admitted as this Orca's own bot mail is, for the owner and whoever
 *  else the sending turn acts for: a paired computer has full access here. A teammate's Orca, over
 *  the share of one bot, reaches only that bot, and its mail is that teammate's ask, in their Home.
 *  `{ to }` is mail for an agent that is no bot, stored as peer mail. */
export async function deliverPeerMailToBot(
  runtime: OrcaRuntimeService,
  sent: z.infer<typeof PeerMailDeliverParams>,
  peerFingerprint: string,
  senderSnapshot: string | undefined,
  teammate: MailingTeammate | null,
  /** Mail a server this Orca dials queued for it: its conversation names that server, and
   *  `alsoOnAdmitted` commits with the request's admission. `sharedBy`: the server is the host of an
   *  agent shared with this account, so its mail is that person's ask. */
  pulled?: {
    environmentId: string
    serverName: string
    sharedBy?: BotRequestPerson
    alsoOnAdmitted: () => void
  }
): Promise<{ delivered: true; newChat?: BotNewChatReceipt } | { to: string; body?: string }> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const newChatLaunchError = sendNewChatLaunchArgumentError(sent)
  if (newChatLaunchError) {
    throw new OrchestrationError('invalid_argument', newChatLaunchError, { effectsApplied: false })
  }
  const named = sent.chat !== undefined || sent.item !== undefined
  // A teammate's mail that answers nothing sent to them is new mail, admitted as theirs.
  const unasked =
    teammate !== null &&
    sent.type === undefined &&
    !named &&
    !db.relayQueue.sentPeerMailAnsweredBy(sent.conversationId, sent.to, sent)
  const params = unasked ? { ...sent, type: 'status' as const } : sent
  // The label is no party here, so the request reads as the owner's own.
  const sender = {
    address: params.senderLabel,
    terminalHandle: null,
    paneKey: null,
    orcaSessionId: null
  }
  // A reply carries no type and is stored as a local reply is, never as a new request.
  const reply = params.type === undefined && !named
  const reach = (): boolean =>
    botAddressReach(runtime, db, params.to, sender, { fromPairedComputer: true }).kind !== 'none'
  if (teammate) {
    await requireSharedBot(runtime, db, params.to, sender, teammate)
  }
  if (reply || (!named && !reach())) {
    return { to: params.to }
  }
  db.peerMail.assertPeerMailConversation(params.conversationId, peerFingerprint)
  const teammateAsker = teammate ? teammateMailAsker(runtime, teammate) : pulled?.sharedBy
  const link = () => {
    db.peerMail.linkPeerMailMessage({
      conversationId: params.conversationId,
      peerFingerprint,
      messageId: params.messageId,
      senderLabel: params.senderLabel,
      ...(teammateAsker ? { teammateAsker } : {}),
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
  const existing = db.inbox.getMessageById(params.messageId)
  if (existing) {
    link()
    const newChat = await readNewChatReceiptForMessage(runtime, existing, params.chat)
    return { delivered: true, ...(newChat ? { newChat } : {}) }
  }
  // A restart while a chat was made for it can leave its request held with no mail; nothing is in flight now.
  db.botRequests.releaseBotRequest(params.messageId)
  admitting.add(params.messageId)
  try {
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
          agent: params.agent,
          model: params.model,
          effort: params.effort,
          item: params.item
        },
        homeOnceClosed: params.homeOnceClosed,
        attachments: params.attachments,
        from: params.senderLabel,
        to: params.to,
        sender,
        routing: { run: undefined },
        messageId: params.messageId,
        senderSnapshot,
        carriedAskers: readPeerMailAskers(params.askers ?? [], !teammateAsker),
        carriedIsFor: readPeerMailAskers(params.isFor ?? [], !teammateAsker),
        ...(teammate
          ? {
              teammate: { accountId: teammate.accountId },
              requireChat: (chat) => requireSharedBot(runtime, db, chat, sender, teammate)
            }
          : {}),
        ...(pulled?.sharedBy ? { sharedBy: pulled.sharedBy } : {}),
        // Who it is from, either side of the pairing: a server this computer pulls from by this
        // computer's catalog name for it, a client by its Orca's name for itself. It grants nothing here.
        pairedSender: {
          computer: pulled
            ? pulled.serverName
            : (agentMessageSenderName(params.sender?.computer) ??
              pairedLabelComputer(params.senderLabel) ??
              ''),
          botName: agentMessageSenderName(params.sender?.bot?.name),
          // `send --on` says whether its chat shows a card (an older Orca's shows none); a pulled ask has one.
          ...(pulled || params.card ? {} : { cardless: true })
        },
        // Its reply and any notice go back over this conversation, linked before the bot is woken.
        onAdmitted: link
      }
    )
    if (!('receipt' in routed)) {
      return routed
    }
    link()
    const newChat =
      'newChat' in routed.receipt && routed.receipt.newChat ? routed.receipt.newChat : undefined
    return { delivered: true, ...(newChat ? { newChat } : {}) }
  } finally {
    admitting.delete(params.messageId)
  }
}

/** A teammate's mail reaches the bot shared with them, one of its chats, or the Run one coordinates; a
 *  Member's, of its chats, only their own. */
async function requireSharedBot(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  to: string,
  sender: Parameters<typeof botAddressReach>[3],
  { botId, accountId, member }: MailingTeammate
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
  if (!member || reached.via !== 'address') {
    return
  }
  const home = reached.chat ? botHomeOfChat(runtime, reached.bot, reached.chat) : 'owner'
  if (home === 'owner' || home.accountId !== accountId) {
    throw new OrchestrationError(
      'bot_not_shared',
      `${to} is somebody else's chat with ${reached.bot.name}. Send to bot:${reached.bot.id} to reach it in your own. Nothing was delivered.`,
      { effectsApplied: false }
    )
  }
}
