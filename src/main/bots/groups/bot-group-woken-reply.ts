// A turn the member opened on its own, as a background task's end wakes it, answers no post, so its
// reply gets a follow-up line of its own, as a worker report's does.
import { isQuietBotResult } from '../../../shared/bot-quiet-result'
import {
  botGroupCompletedReply,
  botGroupWokenOperation,
  type BotGroupTurn
} from '../../../shared/bots/groups/bot-group'
import { ownTurnOpener } from '../../../shared/bots/groups/bot-group-turn-operations'
import { rowsOfTurn, type GroupJournal } from '../../../shared/bots/groups/bot-group-turn-takeovers'
import type { BotGroupReplyIntent } from '../../runtime/orchestration/db/bot-groups/bot-group-reply-intents-db'
import { requireStructuredHost } from '../chats/bot-chat-session'
import { botGroupRoomTakesOver } from './bot-group-follow-up-delivery'
import { continuedRequest } from './bot-group-late-answer'
import { rootOf } from './bot-group-mail-root'
import { handOffGroupMentions, wokenGroupTurnMailed } from './bot-group-mention-handoffs'
import type { BotGroupRuntime } from './bot-group-runtime'
import { continuedOperation, openedByMember, turnGroupOperation } from './bot-group-turn-operation'

type EndedTurn = Pick<BotGroupTurn, 'outcome' | 'durationMs'> & {
  itemId: string
  completed: boolean
}

/** Posts it once, under the request whose work it goes on with, unless a person has stopped that
 *  request or the member has left the room since. Returns its hand-offs, for after the room's queue. */
export async function postWokenGroupReply(
  groups: BotGroupRuntime,
  intent: BotGroupReplyIntent,
  snapshot: GroupJournal,
  ended: EndedTurn,
  isCurrent: () => boolean,
  showPreview = true
): Promise<(() => Promise<void>) | undefined> {
  const { sessionId, groupId, threadId } = intent
  const opener = ended.completed ? ownTurnOpener(snapshot, ended.itemId) : null
  const finished =
    opener && openedByMember(snapshot, opener)
      ? botGroupCompletedReply(rowsOfTurn(snapshot, ended.itemId))
      : null
  if (!finished || isQuietBotResult(finished.text)) {
    return
  }
  const host = await requireStructuredHost(groups.runtime, { refuseDuringShutdown: true })
  const reads = await host.journalReads(sessionId)
  // A line keeps the request it was posted under.
  const postedAs = (itemId: string) =>
    groups.store.message(botGroupWokenOperation(sessionId, itemId))
  const takesOver = botGroupRoomTakesOver(groups, { groupId, threadId })
  const work = await continuedOperation(reads, snapshot, ended.itemId, takesOver, postedAs)
  const servedId = work?.operationId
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
        ...continuedRequest(rootOf(request), work?.recorded ? request : null),
        author: { kind: 'bot', id: botId, name: botName },
        text: '',
        createdAt: Date.now(),
        turns: [turn]
      })
      if (showPreview) {
        const at = Math.max(1, finished.completedAt ?? intent.endedAt)
        groups.store.setLatest(
          groupId,
          { authorName: botName, text: finished.text, at },
          { post: line.sequence }
        )
      }
    })
    groups.changed(groupId)
  }
  const line = groups.store.message(id)
  const turn = line?.turns[0]
  return line && turn
    ? () => handOffGroupMentions(groups, line, turn, finished, isCurrent)
    : undefined
}
