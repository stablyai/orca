// Where a member's end stands: under its post while that is the room's newest line, else as a line
// of its own at the bottom. Its place is that line's number, written with the end itself.
import {
  MOVED_GROUP_TURN,
  type BotGroupMessage,
  type BotGroupTurn
} from '#shared/bots/groups/bot-group'
import type { BotGroupPeerScope } from '#shared/bots/groups/bot-group-schema'
import { isBotGroupPersonPost } from '#shared/bots/groups/bot-group-turn-takeovers'
import { markdownPlainText } from '#shared/markdown/markdown-plain-text'
import { stripSentImagePromptMarkers } from '#shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { sliceAtGraphemeCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { botGroupMessageSummary } from './bot-group-attachments'
import { rootOf } from './bot-group-mail-root'
import type { BotGroupRuntime } from './bot-group-runtime'

// More than one line of any window holds; the screen cuts it where its space ends.
const QUOTED_LIMIT = 500

/** A message's first words as one plain line. */
export function quotedWords(markdown: string): string {
  const text = markdownPlainText(markdown)
  // An absent quote means unrecorded work. Keep visible references like &nbsp; if they decode to blanks.
  const quote =
    !text && markdown.includes('&') ? markdownPlainText(markdown.replaceAll('&', '&amp;')) : text
  return sliceAtGraphemeCodeUnitLimit(quote, QUOTED_LIMIT)
}

/** The request a line continues, with what it answers: `source`'s own words when a person wrote it,
 *  else whatever `source` answers. A source that is not known, or was asked by mail, names none. */
export function continuedRequest(
  { rootRequestId, rootSequence }: Pick<BotGroupPeerScope, 'rootRequestId' | 'rootSequence'>,
  source: BotGroupMessage | null
): Required<Pick<BotGroupMessage, 'rootRequestId' | 'rootSequence' | 'serves'>> {
  const text =
    source?.author.kind === 'owner' && !source.automationRun
      ? quotedWords(stripSentImagePromptMarkers(source.text, source.images?.length ?? 0)) ||
        quotedWords(botGroupMessageSummary(source))
      : ''
  return {
    rootRequestId,
    rootSequence,
    serves: source?.serves ?? {
      // Mail on an older question's thread continues that request, but answers the post that asked.
      id: source ? rootOf(source).rootRequestId : rootRequestId,
      ...(text ? { text } : {})
    }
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
  const line = { createdAt: at, ...continuedRequest(rootOf(message), message) }
  // Mail marks nothing its member had read, so its line moves whole; members who read the line
  // before do not read it again, only the cause of a request of its own.
  if (message.author.kind === 'bot' && message.turns.every((other) => other.mailbox)) {
    const { sequence: _place, ...moving } = message
    const text = message.fromItems || message.fromChat ? message.text : ''
    return store.repost({ ...moving, ...line, text, turns: withTurn(message, turn) })
  }
  // What stays marks what the member had read, and draws nothing in any release.
  const moved: BotGroupTurn = {
    operationId: `${operationId}${MOVED_GROUP_TURN}`,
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
