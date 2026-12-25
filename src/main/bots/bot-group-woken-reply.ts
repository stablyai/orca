// A turn the member opened on its own, as a background task's end wakes it, answers no post, so its
// reply gets a follow-up line of its own, as a worker report's does.
import { parseAgentJournalItemKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { isQuietBotResult } from '../../shared/bot-quiet-result'
import {
  botGroupCompletedReply,
  botGroupWokenOperation,
  type BotGroupTurn
} from '../../shared/bots/bot-group'
import { rowsOfTurn, type GroupJournal } from '../../shared/bots/bot-group-turn-takeovers'
import { structuredAgentTurnAnchors } from '../../shared/native-chat/transcript/turns/native-chat-turn-membership'
import type { BotGroupReplyIntent } from '../runtime/orchestration/db/bot-groups/bot-group-reply-intents-db'
import { requireStructuredHost } from './bot-chat-session'
import { rootOf } from './bot-group-mail-root'
import { handOffGroupMentions } from './bot-group-mention-handoffs'
import type { BotGroupRuntime } from './bot-group-runtime'
import { turnGroupOperation } from './bot-group-turn-operation'

type EndedTurn = Pick<BotGroupTurn, 'outcome' | 'durationMs'> & {
  itemId: string
  completed: boolean
}

/** Such a record names itself; Codex's always names a prompt, which then exists nowhere. A prompt
 *  typed outside Orca has no send either, but its turn is private to that chat. */
function openedByMember(snapshot: GroupJournal, itemId: string): boolean {
  const body = snapshot.items.find((item) => item.itemId === itemId)?.body
  const opener = body?.kind === 'turn' ? body.userItemId : undefined
  return (
    opener === itemId ||
    (opener !== undefined &&
      parseAgentJournalItemKey(opener)?.provider === 'codex' &&
      structuredAgentTurnAnchors(snapshot.items, snapshot.submissions).get(itemId) === itemId)
  )
}

/** Posts it once, under the request the member's last room turn served, unless a person has stopped
 *  that request or the member has left the room since. */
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
  const servedId = await turnGroupOperation(groups, sessionId, reads, ended.itemId)
  const request = servedId ? groups.store.operationMessage(servedId) : null
  const served = request?.turns.find(({ operationId }) => operationId === servedId)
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
      durationMs: ended.durationMs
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
