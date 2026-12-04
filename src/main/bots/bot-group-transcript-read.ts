import { stripQuietBotMarker } from '../../shared/bot-quiet-result'
import type { BotGroupReplyRange } from '../../shared/bots/bot-group-command-schemas'
import type { BotGroupPostedReply } from '../../shared/bots/bot-group-schema'
import type { BotGroupTranscript } from '../../shared/bots/bot-group-transcript'
import type { BotGroupRuntime } from './bot-group-runtime'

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
  const page = { group, messages: [], hasEarlier: false, replies: [] as BotGroupPostedReply[] }
  let remaining = REPLY_BUDGET
  let visited = 0
  let position = range.after
  for (const wake of groups.store.roomReplies.listBotGroupRoomReplyWakes(
    groupId,
    threadId,
    range
  )) {
    if (wake.reply) {
      const turn = wake.reply.turn
      const visible: BotGroupPostedReply = {
        order: wake.reply.order,
        turn: {
          ...turn,
          ...(members.has(turn.sessionId) ? {} : { revoked: true }),
          reply: turn.reply ? stripQuietBotMarker(turn.reply) : undefined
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
        page.replies.push(visible)
      }
    }
    visited += 1
    position = wake.position
  }
  return visited === DETACHED_ROW_LIMIT ? { ...page, nextReply: position } : page
}
