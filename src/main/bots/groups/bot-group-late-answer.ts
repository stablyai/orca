// Where a member's end stands: under its post while that is the room's newest line, else as a line
// of its own at the bottom. Its place is that line's number, written with the end itself.
import type { BotGroupMessage, BotGroupTurn } from '../../../shared/bots/groups/bot-group'
import type { BotGroupPeerScope } from '../../../shared/bots/groups/bot-group-schema'
import { isBotGroupPersonPost } from '../../../shared/bots/groups/bot-group-turn-takeovers'
import { sliceAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'
import { rootOf } from './bot-group-mail-root'
import type { BotGroupRuntime } from './bot-group-runtime'
import { movedGroupTurnId } from './bot-group-turn-rows'

const QUESTION_WORDS_LIMIT = 200

/** The request a line continues, with the first words of the person's post that made it when
 *  `named`. */
export function continuedRequest(
  groups: Pick<BotGroupRuntime, 'store'>,
  root: Pick<BotGroupPeerScope, 'rootRequestId' | 'rootSequence'>,
  named = true
): Required<Pick<BotGroupMessage, 'rootRequestId' | 'rootSequence' | 'serves'>> {
  const { rootRequestId, rootSequence } = root
  const post = named ? groups.store.message(rootRequestId) : null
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
 *  room, with the work it started that still runs after it. Call inside the store's transaction,
 *  with the room's queue held. */
export function saveGroupTurnEnd(
  groups: Pick<BotGroupRuntime, 'store'>,
  message: BotGroupMessage,
  turn: BotGroupTurn,
  at: number
): BotGroupMessage {
  const newest = groups.store.roomMessages(message.groupId, message.threadId, 1)[0]
  // An end that says nothing shows nothing, so it moves nowhere.
  const silent = !turn.reply && turn.outcome === 'success' && turn.answer === undefined
  if (silent || !newest || newest.sequence <= message.sequence) {
    const updated = { ...message, turns: withTurn(message, turn) }
    groups.store.update(updated)
    return updated
  }
  const running = runningWork(groups, message, turn.operationId, newest.sequence)
  const saved = moveToEnd(groups, message, turn, at)
  for (const line of running) {
    moveToEnd(groups, line, line.turns[0], at)
  }
  return saved
}

const withTurn = ({ turns }: BotGroupMessage, saved: BotGroupTurn, was = saved.operationId) =>
  turns.map((turn) => (turn.operationId === was ? saved : turn))

const RUNNING_WORK_LINES = 200

/** The lines `operationId` led to, through any lines between, whose turn still runs. */
function runningWork(
  { store }: Pick<BotGroupRuntime, 'store'>,
  { groupId, threadId, sequence }: BotGroupMessage,
  operationId: string,
  newest: number
): BotGroupMessage[] {
  const limit = Math.min(newest - sequence, RUNNING_WORK_LINES)
  const led = new Set([operationId])
  return store.roomMessages(groupId, threadId, limit).filter((line) => {
    if (line.sequence <= sequence || !line.parentOperationIds?.some((id) => led.has(id))) {
      return false
    }
    line.turns.forEach((turn) => led.add(turn.operationId))
    // One not sent yet is still read from its own line.
    return line.turns.every(
      (turn) =>
        turn.reply === undefined &&
        turn.error === undefined &&
        !turn.revoked &&
        !turn.frozenItems &&
        store.pendingContext(turn.operationId) === null
    )
  })
}

function moveToEnd(
  groups: Pick<BotGroupRuntime, 'store'>,
  message: BotGroupMessage,
  turn: BotGroupTurn,
  at: number
): BotGroupMessage {
  const { store } = groups
  const { operationId, botId, botName, avatar, agent, sessionId, mailbox } = turn
  const { groupId, threadId, requester, answeredBy, parentOperationIds } = message
  const line = { createdAt: at, ...continuedRequest(groups, rootOf(message)) }
  // Mail marks nothing its member had read, so its line moves whole; members who read the line
  // before do not read it again, only the cause of a request of its own.
  if (message.author.kind === 'bot' && message.turns.every((other) => other.mailbox)) {
    const { sequence: _place, ...moving } = message
    const text = message.fromItems || message.fromChat ? message.text : ''
    return store.repost({ ...moving, ...line, text, turns: withTurn(message, turn) })
  }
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
  store.update({ ...message, turns: withTurn(message, moved, operationId) })
  return store.repost({
    id: `reply:${operationId}`,
    groupId,
    ...(threadId ? { threadId } : {}),
    author: { kind: 'bot', id: botId, name: botName },
    text: '',
    ...line,
    ...(requester ? { requester } : {}),
    ...(answeredBy ? { answeredBy } : {}),
    ...(parentOperationIds ? { parentOperationIds } : {}),
    ...(isBotGroupPersonPost(message) ? { answersPerson: true as const } : {}),
    turns: [{ ...turn, mailbox: true }]
  })
}
