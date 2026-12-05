import type { z } from 'zod'
import type { PeerMailDeliverParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { routeBotMail } from '../messaging/bot-chat-address'
import { botChatTakingMail } from '../../bots-chats'
import { botOfAddress, parseBotAddress } from '../../../../../../shared/bot-roster'
import { botAddressReach, receivingBot } from '../messaging/bot-recipient'
import type { BotShareCallerScope } from '../../../callers/rpc-caller-scope'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { pairedLabelComputer } from '../../../../../../shared/orchestration/mailbox/paired-sender-name'
import { readPeerMailAskers } from './peer-mail-askers'
import { agentMessageSenderName } from '../../../../../../shared/agent-session/journal/agent-session-message-source'

// Deliveries being admitted on this Orca, by message id.
const admitting = new Set<string>()

/** The chat a room named, or none (Home Chat) once that chat of the bot takes no mail: a room keeps
 *  the chat its member joined with, and mail for a closed one would never be read. */
async function chatStillTakingMail(
  runtime: OrcaRuntimeService,
  to: string,
  chat: string | undefined
): Promise<string | undefined> {
  const name = parseBotAddress(to)
  const bot = name === null ? undefined : botOfAddress(runtime.bots.list(), name)
  return chat === undefined || !bot || (await botChatTakingMail(runtime, bot, chat))
    ? chat
    : undefined
}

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
  pulled?: { environmentId: string; serverName: string; alsoOnAdmitted: () => void }
): Promise<'delivered' | { to: string; body?: string }> {
  const db = runtime.getOrchestrationDb()
  // The label is no party here, so the request reads as the owner's own.
  const sender = {
    address: params.senderLabel,
    terminalHandle: null,
    paneKey: null,
    orcaSessionId: null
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
  db.assertPeerMailConversation(params.conversationId, peerFingerprint)
  const link = () => {
    db.linkPeerMailMessage({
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
      `This mail is still being delivered on ${runtime.readMachineName()}; nothing more was applied.`,
      { effectsApplied: false, retryable: true }
    )
  }
  // Stored by an attempt that ended before linking it: a duplicate, never a second request.
  if (db.getMessageById(params.messageId)) {
    link()
    return 'delivered'
  }
  // A number names an item in the sender's store, never in this one: a fresh delivery naming one is
  // refused before anything here is resolved, claimed or stored. Replays above still answer.
  if (params.item !== undefined) {
    throw new OrchestrationError('invalid_argument', itemRefusal(params.attachments), {
      effectsApplied: false
    })
  }
  // A restart while a chat was made for it can leave its request held with no mail; nothing is in flight now.
  db.releaseBotRequest(params.messageId)
  admitting.add(params.messageId)
  try {
    // Any other named chat is the sender's own pick, so a closed one is handled as a local `--chat` is.
    const chat = params.homeOnceClosed
      ? await chatStillTakingMail(runtime, params.to, params.chat)
      : params.chat
    const routed = await routeBotMail(
      { runtime, orchestrationCaller: undefined, recordMutationReceipt: undefined },
      {
        params: {
          subject: params.subject,
          body: params.body,
          type: params.type,
          priority: params.priority,
          threadId: params.threadId,
          chat,
          item: params.item
        },
        attachments: params.attachments,
        from: params.senderLabel,
        to: params.to,
        sender,
        routing: { run: undefined },
        messageId: params.messageId,
        senderSnapshot,
        carriedAskers: readPeerMailAskers(params.askers ?? []),
        ...(teammate ? { teammate: { accountId: teammate.accountId } } : {}),
        // Who it is from, either side of the pairing: a server this computer pulls from by this
        // computer's catalog name for it, a client by its Orca's name for itself. It grants nothing here.
        pairedSender: {
          computer: pulled
            ? pulled.serverName
            : (agentMessageSenderName(params.sender?.computer) ??
              pairedLabelComputer(params.senderLabel) ??
              ''),
          botName: agentMessageSenderName(params.sender?.bot?.name)
        },
        // Its reply and any notice go back over this conversation, linked before the bot is woken.
        onAdmitted: link
      }
    )
    if (!('receipt' in routed)) {
      return routed
    }
    link()
    return 'delivered'
  } finally {
    admitting.delete(params.messageId)
  }
}

function itemRefusal(attachments: readonly string[] | undefined): string {
  const files = attachments?.length
    ? ' Files uploaded for it stay unclaimed and become eligible for background cleanup after 7 days.'
    : ''
  return `Mail from another computer can't name an item: item numbers differ between computers. Send it without --item. This delivery applied nothing here.${files}`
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
      `Only the agent shared with you on ${runtime.readMachineName()} takes mail from your agents, and ${to} is not it. Nothing was delivered.`,
      { effectsApplied: false }
    )
  }
}
