import { botGroupPostedReply } from '../../shared/bots/bot-group-room-order'
import type { BotGroupReplyRefresh } from '../../shared/bots/bot-group-command-schemas'
import type { BotGroupTranscript } from '../../shared/bots/bot-group-transcript'
import { settleDeadGroupMailTurns } from './bot-group-dead-mail-turns'
import { collectRemoteAnswers, presentPageAnswers } from './bot-group-remote-answers'
import type { BotGroupRuntime } from './bot-group-runtime'

/** One room's latest page; its `group` carries that room's member sessions. */
export function readBotGroup(
  groups: BotGroupRuntime,
  groupId: string,
  beforeSequence?: number,
  threadId?: string,
  replyRefresh?: BotGroupReplyRefresh
): BotGroupTranscript {
  const group = groups.store.room(groupId, threadId)
  const messages = collectRemoteAnswers(
    groups,
    groups.store.roomMessages(groupId, threadId, 40, beforeSequence)
  )
  settleDeadGroupMailTurns(groups, messages)
  const first = messages[0]?.sequence
  const { wakes, replyCursor } =
    first === undefined
      ? { wakes: [], replyCursor: undefined }
      : groups.store.roomReplyWakes(
          groupId,
          threadId,
          first,
          beforeSequence,
          replyRefresh && { ...replyRefresh, readPage: replyRefresh.revision !== group.revision }
        )
  const presented = presentPageAnswers([...wakes, ...messages])
  const replies = presented.slice(0, wakes.length).flatMap((wake) => {
    const posted = botGroupPostedReply(wake)
    if (!posted) {
      return []
    }
    const { reply: _reply, ...turn } = posted.turn
    return [{ order: posted.order, turn }]
  })
  return {
    group,
    // Saved replies feed later posts' context only; the room renders each turn from its chat.
    messages: presented.slice(wakes.length).map((message) => ({
      ...message,
      turns: message.turns.map(({ reply: _reply, ...turn }) => turn)
    })),
    ...(replies.length > 0 ? { replies } : {}),
    ...(replyCursor !== undefined ? { replyCursor } : {}),
    hasEarlier:
      first !== undefined && groups.store.roomMessages(groupId, threadId, 1, first).length > 0
  }
}
