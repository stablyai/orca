// Where a new bot request sits in its chain, kept on its record for tracing: a turn a request woke
// continues that request's chain.
import { createHash } from 'node:crypto'
import { isOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address'
import type { Bot } from '../../../../../../shared/bot-types'
import type { BotActingTurn } from '../../../../../bots/bot-request-asker'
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
    const row = db.getBotRequest(id)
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

export const BOT_REQUEST_NEW_CHAT_LANDING = 'new'

export function botRequestPerSourceLanding(scopeKey: string, sourceKey: string): string {
  return `per-source:${scopeKey}:${sourceKey}`
}

/** One send: from this turn, to the chat it lands in, of this kind, with this text. Home Chat sends
 *  normalize to null (matching the bot's Home Chat id), while `--chat new`, `per_source_session`,
 *  and named side chats keep distinct tokens. Session ids are keyed by their /clear root. */
export function botRequestSendKey(
  turnKey: string,
  bot: Pick<Bot, 'id' | 'chatSessionId'>,
  chat: string | null,
  purpose: string,
  text: { subject: string; body?: string | null }
): string {
  const digest = createHash('sha256')
    .update(JSON.stringify([text.subject, text.body ?? '']))
    .digest('hex')
  const root = createChatOrcaSessionIdResolver()
  const landsIn = chat === null ? null : isOrcaSessionId(chat) ? root(chat) : chat
  const home = bot.chatSessionId === null ? null : root(bot.chatSessionId)
  return JSON.stringify([turnKey, bot.id, purpose, digest, landsIn === home ? null : landsIn])
}
