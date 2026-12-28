// A turn the member opened on its own, as a background task's end wakes it, answers no post, so its
// reply gets a follow-up line of its own, as a worker report's does.
import { parseAgentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { isQuietBotResult } from '../../../shared/bot-quiet-result'
import {
  botGroupCompletedReply,
  botGroupWokenOperation,
  type BotGroupTurn
} from '../../../shared/bots/groups/bot-group'
import {
  botGroupOrcaContinue,
  botGroupTurnOperation,
  isCommandTurn,
  turnSubmission
} from '../../../shared/bots/groups/bot-group-turn-operations'
import {
  rowsOfTurn,
  type BotGroupTakesOver,
  type GroupJournal
} from '../../../shared/bots/groups/bot-group-turn-takeovers'
import { structuredAgentTurnAnchors } from '../../../shared/native-chat/transcript/turns/native-chat-turn-membership'
import type { JournalSqlReads } from '../../native-chat/agent-session-journal/journal-sql-reads'
import type { BotGroupReplyIntent } from '../../runtime/orchestration/db/bot-groups/bot-group-reply-intents-db'
import { requireStructuredHost } from '../chats/bot-chat-session'
import { botGroupRoomTakesOver } from './bot-group-follow-up-delivery'
import { rootOf } from './bot-group-mail-root'
import { handOffGroupMentions, wokenGroupTurnMailed } from './bot-group-mention-handoffs'
import type { BotGroupRuntime } from './bot-group-runtime'
import { turnGroupOperation } from './bot-group-turn-operation'

type EndedTurn = Pick<BotGroupTurn, 'outcome' | 'durationMs'> & {
  itemId: string
  completed: boolean
}

/** Such a record names itself; Codex's always names a prompt, which then exists nowhere. A prompt
 *  typed outside Orca has no send either, but its turn is private to that chat. */
function openedByMember(
  snapshot: GroupJournal,
  itemId: string,
  anchors: ReadonlyMap<string, string> = structuredAgentTurnAnchors(
    snapshot.items,
    snapshot.submissions
  )
): boolean {
  const opener = turnBody(snapshot, itemId)?.userItemId
  return (
    opener === itemId ||
    (opener !== undefined &&
      parseAgentJournalItemKey(opener)?.provider === 'codex' &&
      anchors.get(itemId) === itemId)
  )
}

function turnBody(snapshot: GroupJournal, itemId: string) {
  const body = snapshot.items.find((item) => item.itemId === itemId)?.body
  return body?.kind === 'turn' ? body : undefined
}

/** One window's part of `continuedOperation`: its answer, or the turn it must be read around next. */
function continuedWithin(
  snapshot: GroupJournal,
  turnItemId: string,
  postedAs: (turnItemId: string) => string | null,
  takesOver: BotGroupTakesOver
): { operationId: string | null } | { before: string } {
  const anchors = structuredAgentTurnAnchors(snapshot.items, snapshot.submissions)
  const turns = [...anchors.keys()]
  let itemId = turnItemId
  for (let at = turns.indexOf(itemId); at >= 0; at = turns.indexOf(itemId)) {
    const send = turnSubmission(snapshot, itemId, anchors)
    if (send && !botGroupOrcaContinue(send) && !isCommandTurn(send, itemId)) {
      return { operationId: botGroupTurnOperation(snapshot, itemId, anchors, takesOver) }
    }
    if (!send && !openedByMember(snapshot, itemId, anchors)) {
      return { operationId: null }
    }
    const posted = send ? null : postedAs(itemId)
    if (posted) {
      return { operationId: posted }
    }
    const before = turnBody(snapshot, itemId)?.originTurnItemId ?? turns[at - 1]
    if (before === undefined) {
      break
    }
    // Only earlier turns are left to find, so a damaged origin can't loop.
    turns.length = at
    itemId = before
  }
  return { before: itemId }
}

/** The operation whose work this turn goes on with: of the turn its record names as its origin, else
 *  of the turn before, back past turns that went on with earlier work too. Null once that reaches a
 *  prompt typed outside Orca, whose work is private to that chat. */
async function continuedOperation(
  groups: BotGroupRuntime,
  { sessionId, groupId, threadId }: BotGroupReplyIntent,
  reads: Pick<JournalSqlReads, 'operationWindow'>,
  journal: GroupJournal,
  turnItemId: string
): Promise<string | null> {
  const takesOver = botGroupRoomTakesOver(groups, { groupId, threadId })
  // A line keeps the request it was posted under.
  const postedAs = (itemId: string) => {
    const id = botGroupWokenOperation(sessionId, itemId)
    return groups.store.message(id) ? id : null
  }
  let snapshot = journal
  for (let itemId = turnItemId; ;) {
    const found = continuedWithin(snapshot, itemId, postedAs, takesOver)
    if ('operationId' in found) {
      return found.operationId
    }
    if (found.before === itemId) {
      return null
    }
    itemId = found.before
    // Holds the turn and the one before it, however long the chat is.
    const window = { itemIds: [itemId], throughAnchoredTurns: true, turnShape: true }
    snapshot = (await reads.operationWindow(window)).snapshot
  }
}

/** Posts it once, under the request whose work it goes on with, unless a person has stopped that
 *  request or the member has left the room since. */
export async function postWokenGroupReply(
  groups: BotGroupRuntime,
  intent: BotGroupReplyIntent,
  snapshot: GroupJournal,
  ended: EndedTurn,
  isCurrent: () => boolean
): Promise<void> {
  const { sessionId, groupId, threadId } = intent
  const finished =
    ended.completed && openedByMember(snapshot, ended.itemId)
      ? botGroupCompletedReply(rowsOfTurn(snapshot, ended.itemId))
      : null
  if (!finished || isQuietBotResult(finished.text)) {
    return
  }
  const host = await requireStructuredHost(groups.runtime, { refuseDuringShutdown: true })
  const reads = await host.journalReads(sessionId)
  const servedId = await continuedOperation(groups, intent, reads, snapshot, ended.itemId)
  // Its mail is kept where the send recorded it, which can be on a later post than it serves.
  const sent = servedId ? await turnGroupOperation(groups, sessionId, reads, ended.itemId) : null
  const request = servedId ? groups.store.operationMessage(servedId) : null
  const served = request?.turns.find(
    (turn) => turn.operationId === servedId && turn.sessionId === sessionId
  )
  const seat = groups.store.memberOf(sessionId)
  if (
    !isCurrent() ||
    !request ||
    !served ||
    request.groupId !== groupId ||
    request.threadId !== threadId ||
    seat?.group.id !== groupId ||
    seat.threadId !== threadId ||
    (seat.member.stoppedThroughSequence ?? 0) >= rootOf(request).rootSequence
  ) {
    return
  }
  const id = botGroupWokenOperation(sessionId, ended.itemId)
  if (!groups.store.message(id)) {
    const mailed = sent ? wokenGroupTurnMailed(groups, sent) : undefined
    const { botId, botName, avatar, avatarColor, avatarOutfit, agent } = served
    const turn: BotGroupTurn = {
      operationId: id,
      botId,
      botName,
      avatar,
      avatarColor,
      avatarOutfit,
      agent,
      sessionId,
      // It read none of the room, like a mail turn.
      mailbox: true,
      reply: finished.text,
      outcome: ended.outcome,
      durationMs: ended.durationMs,
      ...(mailed ? { mailed } : {})
    }
    groups.store.transaction(() => {
      const line = groups.store.append({
        id,
        groupId,
        ...(threadId ? { threadId } : {}),
        ...rootOf(request),
        author: { kind: 'bot', id: botId, name: botName },
        // Room history for the other members; the room shows the reply posted after the line.
        text: `${botName} followed up`,
        createdAt: Date.now(),
        turns: [turn]
      })
      const place = { after: line.sequence, reply: intent.reply }
      const at = Math.max(1, finished.completedAt ?? intent.endedAt)
      groups.store.roomReplies.postBotGroupReply(line, place)
      groups.store.setLatest(groupId, { authorName: botName, text: finished.text, at }, place)
    })
    groups.changed(groupId)
  }
  const line = groups.store.message(id)
  const turn = line?.turns[0]
  if (line && turn) {
    await handOffGroupMentions(groups, line, turn, finished, isCurrent)
  }
}
