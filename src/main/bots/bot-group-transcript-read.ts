import type { z } from 'zod'
import { stripQuietBotMarker } from '../../shared/bot-quiet-result'
import type { BotGroupRead } from '../../shared/bots/bot-group-command-schemas'
import type { BotGroupPostedReply } from '../../shared/bots/bot-group-schema'
import type { BotGroupTranscript } from '../../shared/bots/bot-group-transcript'
import { REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES } from '../../shared/remote-runtime/remote-runtime-memory-limits'
import type { BotGroupRuntime } from './bot-group-runtime'

const TRANSCRIPT_BYTE_LIMIT = (REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES * 3) / 4
const DETACHED_BYTE_LIMIT = 512 * 1024

export function addDetachedBotGroupReplies(
  groups: BotGroupRuntime,
  { groupId, threadId, beforeSequence, includeReplies, replyRefresh }: z.infer<typeof BotGroupRead>,
  page: BotGroupTranscript
): BotGroupTranscript {
  const first = page.messages[0]?.sequence
  if (includeReplies !== true || first === undefined) {
    return page
  }
  const { wakes, updates, replyCursor } = groups.store.roomReplyWakes(
    groupId,
    threadId,
    first,
    beforeSequence,
    replyRefresh,
    page.group.revision
  )
  if (replyCursor !== undefined) {
    page.replyCursor = replyCursor
  }
  if (wakes.length === 0 && updates.length === 0) {
    return page
  }
  // Charge the complete page before adding detachments, leaving space for the RPC envelope.
  const budget =
    Math.min(DETACHED_BYTE_LIMIT, TRANSCRIPT_BYTE_LIMIT - Buffer.byteLength(JSON.stringify(page))) -
    Buffer.byteLength(',"replies":[]')
  let remaining = budget
  const replies: BotGroupPostedReply[] = []
  const add = (reply: BotGroupPostedReply | null): boolean => {
    if (!reply) {
      return true
    }
    const { reply: saved, ...turn } = reply.turn
    const visible = {
      order: reply.order,
      turn: {
        ...turn,
        reply: saved ? stripQuietBotMarker(saved) : undefined,
        answer: turn.answer?.slice(0, 16_000)
      }
    }
    const bytes = Buffer.byteLength(JSON.stringify(visible)) + 1
    if (bytes >= budget) {
      return true
    }
    if (bytes >= remaining) {
      return false
    }
    remaining -= bytes
    replies.push(visible)
    return true
  }
  // A busy room can finish more than a page between reads. Resume at the last commit examined.
  let commit = replyRefresh?.afterId
  for (const update of updates) {
    if (!add(update.reply)) {
      break
    }
    commit = update.commit
  }
  if (updates.length > 0) {
    page.replyCursor = commit
  }
  for (const wake of wakes) {
    if (!add(wake.reply)) {
      break
    }
  }
  if (replies.length > 0) {
    page.replies = replies.sort(
      (a, b) => a.order.after - b.order.after || a.order.reply - b.order.reply
    )
  }
  return page
}
