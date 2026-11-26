// The chain a turn's sends and items record: the request's that opened the turn, else the turn's own.
import { createHash } from 'node:crypto'
import type { Bot } from '../../../../../../shared/bot-types'
import type { BotActingTurn } from '../../../../../bots/access/bot-request-asker'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { createChatOrcaSessionIdResolver } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  botRequestStartOf,
  type BotItemOrigin,
  type BotRequestStart
} from '../../../../../../shared/bots/bot-item-origin'
import { actsForOwner } from '../../../../../../shared/bots/bot-acts-for'
import { isBotGroupMemberSession } from '../../../../../../shared/bots/bot-group'

export type BotRequestChain = {
  /** The new request's hop: 1 from a turn that took no request, one past the deepest one it took. */
  depth: number
  /** The chain's key, the request's that opened the turn; null for a send no turn names, which starts its own. */
  rootKey: string | null
  /** The sending turn, which with a send's target and text names that send; null when no turn does. */
  turnKey: string | null
  /** How the chain started: the turn's own start, or the one its opening request recorded. */
  start: BotRequestStart
}

type ChainTurn = Pick<
  BotActingTurn,
  | 'rootItemId'
  | 'requestIds'
  | 'askedBy'
  | 'openedBy'
  | 'openedAt'
  | 'ownerRequest'
  | 'openedItemId'
>

/** A turn no request woke starts its chain: who or what sent the message that opened it. */
function turnStart(sessionId: string | null, turn: ChainTurn): BotRequestStart {
  return {
    kind: isBotGroupMemberSession(sessionId)
      ? 'group'
      : (turn.openedBy ?? (actsForOwner(turn.askedBy) ? 'owner' : 'person')),
    at: turn.openedAt ?? null,
    request: turn.ownerRequest ?? null
  }
}

/** A start Orca can't tell: a record written before Orca kept it, or a turn it couldn't read. */
export const UNKNOWN_REQUEST_START: BotRequestStart = { kind: 'bot', at: null, request: null }

/** The start a request's record carries. */
function recordedStart(record: string): BotRequestStart {
  try {
    const parsed: unknown = JSON.parse(record)
    const start =
      typeof parsed === 'object' && parsed !== null && 'start' in parsed ? parsed.start : null
    return botRequestStartOf(start) ?? UNKNOWN_REQUEST_START
  } catch {
    return UNKNOWN_REQUEST_START
  }
}

/** An earlier request the chain joins in place of its own. */
export type BotRequestJoins = {
  /** `item add --from-item`: the named item's request, joined by its key alone. */
  fromItemKey?: string
  /** The request the turn continues, by Orca's records (bot-continued-request.ts): its key and start. */
  continues?: BotTurnContinues | null
}

/** A request a turn continues: its key, when it has one, and how it started. */
export type BotTurnContinues = { rootKey?: string; start: BotRequestStart }

/** Read from Orca's records of the waking requests, never from the sender's text. */
export function botRequestChain(
  db: OrchestrationDb,
  sessionId: string | null,
  turn: ChainTurn,
  joins: BotRequestJoins = {}
): BotRequestChain {
  const { fromItemKey, continues } = joins
  const turnKey = sessionId && turn.rootItemId ? `${sessionId}:${turn.rootItemId}` : null
  const parents = turn.requestIds.flatMap((id) => {
    const row = db.getBotRequest(id)
    return row ? [row] : []
  })
  const depth = parents.length === 0 ? 1 : Math.max(...parents.map((row) => row.depth)) + 1
  // Only a turn a request opened has no openedBy; a request steered in later still counts for depth.
  const openingRequest = turn.openedBy === undefined ? parents[0] : undefined
  if (!openingRequest) {
    const ownKey = sessionId && turn.openedItemId ? `${sessionId}:${turn.openedItemId}` : turnKey
    return {
      depth,
      rootKey: fromItemKey ?? continues?.rootKey ?? ownKey,
      turnKey,
      start: continues?.start ?? turnStart(sessionId, turn)
    }
  }
  return {
    depth,
    rootKey: fromItemKey ?? continues?.rootKey ?? openingRequest.root_key,
    turnKey,
    start: continues?.start ?? recordedStart(openingRequest.record)
  }
}

/** The request a bot request is for, as the items its receiving bot makes for it record it. */
export function botRequestOrigin(db: OrchestrationDb, messageId: string): BotItemOrigin | null {
  const row = db.getBotRequest(messageId)
  return row ? { rootKey: row.root_key, ...recordedStart(row.record) } : null
}

/** The request an item made in this turn records: the chain a send from the same turn records, so
 *  a request's items and the requests it led to share one key. Null when no turn names one. */
export function botTurnRequestOrigin(
  db: OrchestrationDb,
  sessionId: string,
  turn: ChainTurn,
  joins: BotRequestJoins = {}
): BotItemOrigin | null {
  const { rootKey, start } = botRequestChain(db, sessionId, turn, joins)
  return rootKey ? { rootKey, ...start } : null
}

/** One send: from this turn, to the chat it lands in, of this kind, with this text. Naming the bot
 *  reaches its Home Chat, so naming that chat's id is the same send, even once a first send has started
 *  it. Chats are keyed by their /clear root, so each spelling of one chat is the same send. */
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
  const landsIn = chat === null ? null : root(chat)
  const home = bot.chatSessionId === null ? null : root(bot.chatSessionId)
  return JSON.stringify([turnKey, bot.id, purpose, digest, landsIn === home ? null : landsIn])
}
