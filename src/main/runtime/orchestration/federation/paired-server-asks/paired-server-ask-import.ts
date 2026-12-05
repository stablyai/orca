// What this computer does with an item a paired server queued for it, decided once at import, in
// one write, so a slow admission never holds the pull: an ask from an allowed server is admitted
// after the acknowledgment, one from a server no one chose about yet waits behind that server's one
// prompt, and one from a dismissed server, or for no active agent, is declined.
import { z } from 'zod'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { isGeneratedId } from '../../db/generated-id'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  ClientAskPayload,
  ClientReplyPayload
} from '../../../../../shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import type { PeerMailSender } from '../../../../../shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import { botOfAddress, parseBotAddress } from '../../../../../shared/bot-roster'
import { toSafeDisplayLine } from '../../../../../shared/text/display-text-safety'
import { runLifecycleWriteTransaction } from '../../db/lifecycle-write-transaction-runner'
import { peerMailSenderSnapshot } from '../peer-mail/peer-mail-sender-snapshot'
import { storePeerMailForAgent } from '../../../rpc/methods/orchestration/federation/peer-mail-agent-store'
import {
  dropPairedServerAsk,
  getPairedServerAsk,
  getPairedServerAccess,
  holdPairedServerAsk,
  listPairedServerAsks
} from '../../db/federation/paired-server-asks-store'
import type { PairedServerAsks } from './paired-server-asks-pull'
import { notifyPairedServerCardsChanged } from './paired-server-card-notices'
import {
  noPairedAskEffects,
  publishPairedAskEffects,
  type PairedAskEffects
} from './paired-server-ask-effects'
import {
  declinePairedServerAsk,
  isDeclined,
  safeJson,
  type PairedServerDeclineReason
} from './paired-server-ask-decline'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'

const Withdrawn = lazyZodSchema(() => z.object({ requestId: z.string().min(1) }))

export type PulledItem = {
  conversationId: string
  messageId: string
  kind?: string
  payload: string
}

export const PAIRED_SERVER_ITEM_KINDS: ReadonlySet<string> = new Set([
  'client_ask',
  'client_reply',
  'client_ask_withdraw'
])

/** Names and subjects from another machine stay one line, so none reads as this computer's own text. */
function plainSender(sender: PeerMailSender | undefined): PeerMailSender | undefined {
  return (
    sender && {
      ...sender,
      name: sender.name === null ? null : toSafeDisplayLine(sender.name),
      computer: toSafeDisplayLine(sender.computer),
      ...(sender.bot ? { bot: { ...sender.bot, name: toSafeDisplayLine(sender.bot.name) } } : {})
    }
  )
}

function plain<T extends { senderLabel: string; subject: string; sender?: PeerMailSender }>(
  mail: T
): T {
  const sender = plainSender(mail.sender)
  return {
    ...mail,
    senderLabel: toSafeDisplayLine(mail.senderLabel) || 'Agent',
    subject: toSafeDisplayLine(mail.subject),
    ...(sender ? { sender } : {})
  }
}

/** A conversation this computer already keeps for this server under this pairing. */
function knownConversation(db: OrchestrationDb, asks: PairedServerAsks, conversationId: string) {
  const conversation = db.getPeerMailConversation(conversationId)
  return conversation?.role === 'peer' &&
    conversation.environment_id === asks.environmentId &&
    conversation.peer_fingerprint === asks.pairing
    ? conversation
    : undefined
}

/** Whether the agent `to` names took part in the conversation: mail a person or an allowance admitted
 *  to it there. A decline, a withdraw or a held card names an agent without admitting anything. */
function tookPart(db: OrchestrationDb, conversationId: string, to: string): boolean {
  return (
    db.db
      .prepare(
        `SELECT 1 FROM peer_mail_messages p JOIN messages m ON m.id = p.message_id
         WHERE p.conversation_id = ? AND m.to_handle = ? LIMIT 1`
      )
      .get(conversationId, to) !== undefined
  )
}

/** The conversation the server opened for its agents' asks, as this computer keeps it. */
function openReversedConversation(
  db: OrchestrationDb,
  asks: PairedServerAsks,
  conversationId: string
): void {
  db.assertPeerMailConversation(conversationId, asks.pairing)
  if (!db.getPeerMailConversation(conversationId)) {
    db.db
      .prepare(
        `INSERT INTO peer_mail_conversations (conversation_id, role, peer_fingerprint, environment_id)
         VALUES (?, 'peer', ?, ?)`
      )
      .run(conversationId, asks.pairing, asks.environmentId)
  }
}

function decideAsk(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  asks: PairedServerAsks,
  item: PulledItem,
  ask: z.infer<typeof ClientAskPayload>
): PairedAskEffects {
  const effects = noPairedAskEffects()
  const name = parseBotAddress(ask.to)
  const bot = name ? botOfAddress(runtime.bots.list(), name) : null
  const row = {
    message_id: item.messageId,
    conversation_id: item.conversationId,
    server_key: asks.serverKey,
    environment_id: asks.environmentId,
    root_session: ask.rootSession,
    payload: JSON.stringify(ask)
  }
  const decline = (reason: PairedServerDeclineReason) => {
    effects.noticeQueued = declinePairedServerAsk(
      runtime,
      db,
      {
        conversationId: item.conversationId,
        messageId: item.messageId,
        to: ask.to,
        subject: ask.subject
      },
      reason
    )
  }
  const access = getPairedServerAccess(db, asks.serverKey)?.state
  if (access === 'dismissed') {
    decline({ kind: 'server_blocked', serverName: asks.serverName })
  } else if (!bot || bot.paused || !runtime.bots.enabled()) {
    decline({ kind: 'no_active_bot' })
  } else if (access === 'allowed') {
    holdPairedServerAsk(db, { ...row, bot_id: bot.id, state: 'admit' })
  } else {
    holdPairedServerAsk(db, { ...row, bot_id: bot.id, state: 'card' })
    // Only the server's first waiting ask shows a prompt; a later one joins its waiting list, which
    // the server chat's ask rows read on a chats notice.
    if (listPairedServerAsks(db, { state: 'card', serverKey: asks.serverKey }).length === 1) {
      effects.cards = new Set([bot.id])
    } else {
      effects.chats = true
    }
  }
  return effects
}

/** Imports one item; a replay changes nothing. Returns whether a card now waits for a person. */
export async function importPairedServerItem(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  asks: PairedServerAsks,
  item: PulledItem
): Promise<{ card: boolean }> {
  // Replies wait in the relay keyed by conversation; any other id could name a dispatch there.
  if (!isGeneratedId(item.conversationId, 'peerconv')) {
    console.warn(
      `[orchestration] Dropped ${item.kind ?? 'item'} ${item.messageId} from a paired server: invalid conversation ID`
    )
    return { card: false }
  }
  const json = safeJson(item.payload)
  if (item.kind === 'client_ask_withdraw') {
    const withdrawn = Withdrawn.safeParse(json)
    const card = withdrawn.success ? getPairedServerAsk(db, withdrawn.data.requestId) : undefined
    // Only the server and conversation that sent it can take it back.
    if (
      card &&
      card.environment_id === asks.environmentId &&
      card.conversation_id === item.conversationId &&
      dropPairedServerAsk(db, card.message_id, 'card')
    ) {
      // The server's prompt may move to the agent its next waiting ask names.
      notifyPairedServerCardsChanged(runtime)
    }
    return { card: false }
  }
  if (item.kind === 'client_reply') {
    const reply = ClientReplyPayload.safeParse(json)
    if (reply.success && knownConversation(db, asks, item.conversationId)) {
      // A reply on a conversation an agent here took part in goes to that agent with no consent step.
      const data = plain(reply.data)
      await storePeerMailForAgent(
        runtime,
        {
          conversationId: item.conversationId,
          messageId: item.messageId,
          senderLabel: data.senderLabel,
          subject: data.subject,
          threadId: data.threadId ?? undefined,
          replyTo: data.replyTo,
          to: data.to,
          body: data.body,
          peerFingerprint: asks.pairing,
          environmentId: asks.environmentId,
          senderSnapshot: peerMailSenderSnapshot(data.senderLabel, data.sender),
          admits: (to) => tookPart(db, item.conversationId, to),
          keepLegacyAttachedRouting: true
        },
        () => (db.getPeerMailMessage(item.messageId) ? true : null)
      )
    } else {
      console.warn(
        `[orchestration] Dropped reply ${item.messageId} from a paired server: no ask here opened its conversation`
      )
    }
    return { card: false }
  }
  const ask = ClientAskPayload.safeParse(json)
  if (!ask.success) {
    console.warn(`[orchestration] Dropped an unreadable ask ${item.messageId} from a paired server`)
    return { card: false }
  }
  // Already decided: held, admitted, or declined (its notice is queued under its id).
  if (
    db.getPeerMailMessage(item.messageId) ||
    isHeld(db, item.messageId) ||
    isDeclined(db, item.conversationId, item.messageId)
  ) {
    return { card: false }
  }
  // The conversation and the decision commit together; what they announce goes after commit.
  const effects = runLifecycleWriteTransaction(db.db, 'paired_ask_import', () => {
    openReversedConversation(db, asks, item.conversationId)
    const data = plain(ask.data)
    if (data.item === undefined) {
      return decideAsk(runtime, db, asks, item, data)
    }
    // Item numbers are each computer's own, so an ask naming one is declined, never held or admitted.
    const declined = noPairedAskEffects()
    declined.noticeQueued = declinePairedServerAsk(runtime, db, {
      conversationId: item.conversationId,
      messageId: item.messageId,
      to: data.to,
      subject: data.subject
    })
    return declined
  })
  publishPairedAskEffects(runtime, db, effects)
  return { card: isHeld(db, item.messageId, 'card') }
}

function isHeld(db: OrchestrationDb, messageId: string, state?: 'card'): boolean {
  return (
    db.db
      .prepare(
        'SELECT 1 FROM paired_server_asks WHERE message_id = ? AND (?2 IS NULL OR state = ?2)'
      )
      .get(messageId, state ?? null) !== undefined
  )
}
