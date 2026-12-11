import { botGroupReportId } from '../../shared/bots/bot-group-report'
import { stripQuietBotMarker } from '../../shared/bot-quiet-result'
import type { BotGroupReplyRange } from '../../shared/bots/bot-group-command-schemas'
import type { BotGroupPostedReply } from '../../shared/bots/bot-group-schema'
import type { BotGroupTranscript } from '../../shared/bots/bot-group-transcript'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import type { BotGroupRuntime } from './bot-group-runtime'
import { settleDeadGroupMailTurns } from './bot-group-dead-mail-turns'
import { collectRemoteAnswers, presentPageAnswers } from './bot-group-remote-answers'
import { presentBotGroupPageMessage } from './bot-group-turn-rows'

const REPLY_BUDGET = 512 * 1024 - Buffer.byteLength(',"replies":[]')
const DETACHED_ROW_LIMIT = 40

export function readBotGroupReplies(
  groups: BotGroupRuntime,
  groupId: string,
  threadId: string | undefined,
  range: BotGroupReplyRange
): BotGroupTranscript {
  const group = groups.store.room(groupId, threadId)
  const members = new Set(group.members.map((member) => member.sessionId))
  const replies: BotGroupPostedReply[] = []
  const page = { group, messages: [], hasEarlier: false, replies }
  let remaining = REPLY_BUDGET
  let visited = 0
  let position = range.after
  const wakes = groups.store.roomReplies.listBotGroupRoomReplyWakes(groupId, threadId, range)
  for (const { reply, position: next } of wakes) {
    if (reply && !groups.store.message(botGroupReportId(reply.turn.operationId))) {
      const turn = reply.turn
      const visible: BotGroupPostedReply = {
        order: reply.order,
        turn: {
          ...turn,
          ...(members.has(turn.sessionId) ? {} : { revoked: true }),
          reply: turn.reply ? stripQuietBotMarker(turn.reply) : undefined,
          answer: turn.answer && sliceAtCodeUnitLimit(turn.answer, 16_000)
        }
      }
      let bytes = Buffer.byteLength(JSON.stringify(visible)) + 1
      if (bytes > REPLY_BUDGET) {
        visible.turn.workerDispatchIds = undefined
        visible.turn.frozenItems = undefined
        visible.turn.avatar = null
        bytes = Buffer.byteLength(JSON.stringify(visible)) + 1
      }
      if (bytes <= REPLY_BUDGET && bytes > remaining) {
        return { ...page, nextReply: position }
      }
      if (bytes <= remaining) {
        remaining -= bytes
        replies.push(visible)
      }
    }
    visited += 1
    position = next
  }
  return visited === DETACHED_ROW_LIMIT ? { ...page, nextReply: position } : page
}

/** One room's latest page; its `group` carries that room's member sessions. */
export function readBotGroup(
  groups: BotGroupRuntime,
  groupId: string,
  beforeSequence?: number,
  threadId?: string
) {
  const group = groups.store.room(groupId, threadId)
  const messages = collectRemoteAnswers(
    groups,
    groups.store.roomMessages(groupId, threadId, 40, beforeSequence)
  )
  settleDeadGroupMailTurns(groups, messages)
  return {
    group: { ...group, placementRevision: group.placementRevision ?? 0 },
    messages: presentPageAnswers(messages).map((message) =>
      presentBotGroupPageMessage(groups, message)
    ),
    hasEarlier:
      messages.length > 0 &&
      groups.store.roomMessages(groupId, threadId, 1, messages[0].sequence).length > 0
  }
}
