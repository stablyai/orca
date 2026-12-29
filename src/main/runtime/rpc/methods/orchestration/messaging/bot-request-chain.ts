// Where a new bot request sits in its chain, kept on its record for tracing: a turn a request woke
// continues that request's chain.
import { createHash } from 'node:crypto'
import type { Bot } from '#shared/bot-types'
import type { OrchestrationSendResult } from '#shared/orchestration/mailbox/orchestration-send-result'
import type { BotRequestAdmission } from '../../../../orchestration/db/bot-requests/bot-request-store'
import { exposeMessage } from './mailbox-message-receipt'
import type { BotActingTurn } from '../../../../../bots/access/bot-request-asker'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { createChatOrcaSessionIdResolver } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'

export type BotRequestChain = {
  /** The new request's hop: 1 from a person's turn, one past the deepest request that woke the turn. */
  depth: number
  /** The chain's key, its first waking request's; null for a send no turn names, which starts its own. */
  rootKey: string | null
  /** The sending turn, which with a send's target and text names that send; null when no turn does. */
  turnKey: string | null
}

/** Read from Orca's records of the waking requests, never from the sender's text. */
export function botRequestChain(
  db: OrchestrationDb,
  sessionId: string | null,
  turn: Pick<BotActingTurn, 'rootItemId' | 'requestIds'>
): BotRequestChain {
  const turnKey = sessionId && turn.rootItemId ? `${sessionId}:${turn.rootItemId}` : null
  const parents = turn.requestIds.flatMap((id) => {
    const row = db.botRequests.getBotRequest(id)
    return row ? [row] : []
  })
  if (parents.length === 0) {
    return { depth: 1, rootKey: turnKey, turnKey }
  }
  return {
    depth: Math.max(...parents.map((row) => row.depth)) + 1,
    rootKey: parents[0].root_key,
    turnKey
  }
}

/** One send: from this turn, to the chat it lands in, of this kind, with this text and payload. Naming
 *  the bot reaches its Home Chat, so naming that chat's id is the same send, even once a first send has
 *  started it. Chats are keyed by their /clear root, so each spelling of one chat is the same send. */
export function botRequestSendKey(
  turnKey: string,
  bot: Pick<Bot, 'id' | 'chatSessionId'>,
  chat: string | null,
  purpose: string,
  text: { subject: string; body?: string | null; payload?: string; model?: string; effort?: string }
): string {
  const selection = text.model === undefined ? [] : [text.model, text.effort ?? null]
  const digest = createHash('sha256')
    .update(
      JSON.stringify([
        text.subject,
        text.body ?? '',
        ...(text.payload === undefined ? [] : [text.payload]),
        ...selection
      ])
    )
    .digest('hex')
  const root = createChatOrcaSessionIdResolver()
  const landsIn = chat === null ? null : root(chat)
  const home = bot.chatSessionId === null ? null : root(bot.chatSessionId)
  return JSON.stringify([turnKey, bot.id, purpose, digest, landsIn === home ? null : landsIn])
}

export function duplicateBotRequestReceipt(
  db: OrchestrationDb,
  name: string,
  blocked: Extract<BotRequestAdmission, { kind: 'duplicate' }>
): { sent: false; receipt: OrchestrationSendResult } {
  const earlier = db.inbox.getMessageById(blocked.messageId)
  return {
    sent: false,
    receipt: {
      ...(earlier ? { message: exposeMessage(earlier) } : {}),
      duplicate: true,
      next: earlier
        ? `${name} already has this request, so no second message was sent.`
        : `Orca cannot confirm that ${name} received the first request. Check that send's own result and your mail for a reply before deciding whether to ask again.`
    }
  }
}
