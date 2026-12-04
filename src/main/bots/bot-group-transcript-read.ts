import { stripQuietBotMarker } from '../../shared/bot-quiet-result'
import type { BotGroupReplyRange } from '../../shared/bots/bot-group-command-schemas'
import type { BotGroupPostedReply } from '../../shared/bots/bot-group-schema'
import type { BotGroupTranscript } from '../../shared/bots/bot-group-transcript'
import type { BotGroupRuntime } from './bot-group-runtime'

const DETACHED_BYTE_LIMIT = 512 * 1024
const DETACHED_ROW_LIMIT = 40

export function readBotGroupReplies(
  groups: BotGroupRuntime,
  groupId: string,
  threadId: string | undefined,
  range: BotGroupReplyRange
): BotGroupTranscript {
  const group = groups.store.room(groupId, threadId)
  const members = new Set(group.members.map((member) => member.sessionId))
  const page: BotGroupTranscript = { group, messages: [], hasEarlier: false }
  const replies: BotGroupPostedReply[] = []
  let remaining = DETACHED_BYTE_LIMIT - Buffer.byteLength(',"replies":[]')
  let visited = 0
  let more = false
  let position = range.after
  for (const wake of groups.store.roomReplyWakes(groupId, threadId, range)) {
    if (wake.reply) {
      const { reply: saved, ...turn } = wake.reply.turn
      const visible: BotGroupPostedReply = {
        order: wake.reply.order,
        turn: {
          ...turn,
          ...(members.has(turn.sessionId) ? {} : { revoked: true }),
          reply: saved ? stripQuietBotMarker(saved) : undefined,
          answer: turn.answer?.slice(0, 16_000)
        }
      }
      let bytes = Buffer.byteLength(JSON.stringify(visible)) + 1
      if (bytes >= DETACHED_BYTE_LIMIT) {
        visible.turn.workerDispatchIds = undefined
        visible.turn.frozenItems = undefined
        visible.turn.avatar = null
        bytes = Buffer.byteLength(JSON.stringify(visible)) + 1
      }
      if (bytes >= remaining) {
        more = true
        break
      }
      remaining -= bytes
      replies.push(visible)
    }
    visited += 1
    position = wake.position
  }
  if (replies.length > 0) {
    page.replies = replies
  }
  if (position && (more || visited === DETACHED_ROW_LIMIT)) {
    page.nextReply = position
  }
  return page
}
