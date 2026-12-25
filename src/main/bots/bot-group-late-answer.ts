// Where a member's end stands: under its post while that is the room's newest line, else as a line
// of its own at the bottom. Its place is that line's number, written with the end itself.
import type { BotGroupMessage, BotGroupTurn } from '../../shared/bots/bot-group'
import type { BotGroupPeerScope } from '../../shared/bots/bot-group-schema'
import { isBotGroupPersonPost } from '../../shared/bots/bot-group-turn-takeovers'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import { rootOf } from './bot-group-mail-root'
import type { BotGroupRuntime } from './bot-group-runtime'
import { movedGroupTurnId } from './bot-group-turn-rows'

const QUESTION_WORDS_LIMIT = 200

/** The request a line continues, with the first words of the person's post that made it. */
export function continuedRequest(
  groups: Pick<BotGroupRuntime, 'store'>,
  root: Pick<BotGroupPeerScope, 'rootRequestId' | 'rootSequence'>
): Required<Pick<BotGroupMessage, 'rootRequestId' | 'rootSequence' | 'serves'>> {
  const { rootRequestId, rootSequence } = root
  const post = groups.store.message(rootRequestId)
  const words =
    post?.author.kind === 'owner' ? post.text.trim() || post.images?.[0]?.name || '' : ''
  const text = sliceAtCodeUnitLimit(words.replace(/\s+/g, ' '), QUESTION_WORDS_LIMIT)
  return {
    rootRequestId,
    rootSequence,
    serves: { id: rootRequestId, ...(text ? { text } : {}) }
  }
}

/** Saves `turn` as ended on `message`, or on a line of its own when something newer stands in the
 *  room. Call inside the store's transaction, with the room's queue held. */
export function saveGroupTurnEnd(
  groups: Pick<BotGroupRuntime, 'store'>,
  message: BotGroupMessage,
  turn: BotGroupTurn,
  at: number
): BotGroupMessage {
  const { store } = groups
  const { operationId } = turn
  const withTurn = (saved: BotGroupTurn) =>
    message.turns.map((other) => (other.operationId === operationId ? saved : other))
  const newest = store.roomMessages(message.groupId, message.threadId, 1)[0]
  // An end that says nothing shows nothing, so it moves nowhere.
  const silent = !turn.reply && turn.outcome === 'success' && turn.answer === undefined
  if (silent || !newest || newest.sequence <= message.sequence) {
    const updated = { ...message, turns: withTurn(turn) }
    store.update(updated)
    return updated
  }
  const { groupId, threadId, requester, answeredBy } = message
  const line = { createdAt: at, ...continuedRequest(groups, rootOf(message)) }
  // Mail marks nothing its member had read, so its line moves whole; members who read the line
  // before do not read it again, only the cause of a request of its own.
  if (message.author.kind === 'bot' && message.turns.every(({ mailbox }) => mailbox)) {
    const { sequence: _place, ...moving } = message
    const text = message.fromItems || message.fromChat ? message.text : ''
    return store.repost({ ...moving, ...line, text, turns: withTurn(turn) })
  }
  const { botId, botName, avatar, agent, sessionId, mailbox } = turn
  // What stays marks what the member had read, and draws nothing in any release.
  const moved: BotGroupTurn = {
    operationId: movedGroupTurnId(operationId),
    botId,
    botName,
    avatar,
    agent,
    sessionId,
    ...(mailbox ? { mailbox } : {}),
    ...(turn.placed ? { placed: true } : {}),
    reply: null,
    openerKeepsTurn: true
  }
  store.update({ ...message, turns: withTurn(moved) })
  return store.repost({
    id: `reply:${operationId}`,
    groupId,
    ...(threadId ? { threadId } : {}),
    author: { kind: 'bot', id: botId, name: botName },
    text: '',
    ...line,
    ...(requester ? { requester } : {}),
    ...(answeredBy ? { answeredBy } : {}),
    ...(isBotGroupPersonPost(message) ? { answersPerson: true as const } : {}),
    turns: [{ ...turn, mailbox: true }]
  })
}
