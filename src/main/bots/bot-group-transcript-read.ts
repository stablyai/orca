import { botGroupPostedReply } from '../../shared/bots/bot-group-room-order'
import type { BotGroupReplyRefresh } from '../../shared/bots/bot-group-command-schemas'
import type { BotGroupPostedReply } from '../../shared/bots/bot-group-schema'
import type { BotGroupTranscript } from '../../shared/bots/bot-group-transcript'
import { settleDeadGroupMailTurns } from './bot-group-dead-mail-turns'
import { collectRemoteAnswers, presentPageAnswers } from './bot-group-remote-answers'
import type { BotGroupRuntime } from './bot-group-runtime'

// Stay safely under the 4 MiB relay/RPC frame cap, leaving headroom for JSON-RPC framing.
const TRANSCRIPT_REPLIES_PAYLOAD_CAP_BYTES = 3 * 1024 * 1024
const REPLIES_FIELD_OVERHEAD_BYTES = Buffer.byteLength(',"replies":', 'utf8')

function fitRepliesToBudget(
  replies: BotGroupPostedReply[],
  budgetBytes: number
): BotGroupPostedReply[] {
  if (replies.length === 0 || budgetBytes < 2) {
    return []
  }
  const entries = replies.map((reply) => ({
    reply,
    bytes: Buffer.byteLength(JSON.stringify(reply), 'utf8')
  }))
  let total = 2 + entries.reduce((sum, entry) => sum + entry.bytes, 0) + (entries.length - 1)
  if (total <= budgetBytes) {
    return replies
  }
  // Shed inline frozenItems oldest-first before dropping any detached reply.
  for (const entry of entries) {
    if (total <= budgetBytes) {
      break
    }
    if (!entry.reply.turn.frozenItems) {
      continue
    }
    const { frozenItems: _frozenItems, ...turn } = entry.reply.turn
    const stripped: BotGroupPostedReply = { ...entry.reply, turn }
    const strippedBytes = Buffer.byteLength(JSON.stringify(stripped), 'utf8')
    total -= entry.bytes - strippedBytes
    entry.reply = stripped
    entry.bytes = strippedBytes
  }
  let start = 0
  while (start < entries.length && total > budgetBytes) {
    total -= entries[start]!.bytes + (start + 1 < entries.length ? 1 : 0)
    start += 1
  }
  return entries.slice(start).map((entry) => entry.reply)
}

/** One room's latest page; its `group` carries that room's member sessions. */
export function readBotGroup(
  groups: BotGroupRuntime,
  groupId: string,
  beforeSequence?: number,
  threadId?: string,
  replyRefresh?: BotGroupReplyRefresh,
  { includeReplies = true }: { includeReplies?: boolean } = {}
): BotGroupTranscript {
  const group = groups.store.room(groupId, threadId)
  const messages = collectRemoteAnswers(
    groups,
    groups.store.roomMessages(groupId, threadId, 40, beforeSequence)
  )
  settleDeadGroupMailTurns(groups, messages)
  const first = messages[0]?.sequence
  const { wakes, replyCursor } =
    !includeReplies || first === undefined
      ? { wakes: [], replyCursor: undefined }
      : groups.store.roomReplyWakes(
          groupId,
          threadId,
          first,
          beforeSequence,
          replyRefresh && { ...replyRefresh, readPage: replyRefresh.revision !== group.revision }
        )
  const presented = presentPageAnswers([...wakes, ...messages])
  const rawReplies = presented.slice(0, wakes.length).flatMap((wake) => {
    const posted = botGroupPostedReply(wake)
    if (!posted) {
      return []
    }
    const { reply: _reply, ...turn } = posted.turn
    return [{ order: posted.order, turn }]
  })
  const base: BotGroupTranscript = {
    group,
    // Saved replies feed later posts' context only; the room renders each turn from its chat.
    messages: presented.slice(wakes.length).map((message) => ({
      ...message,
      turns: message.turns.map(({ reply: _reply, ...turn }) => turn)
    })),
    ...(replyCursor !== undefined ? { replyCursor } : {}),
    hasEarlier:
      first !== undefined && groups.store.roomMessages(groupId, threadId, 1, first).length > 0
  }
  if (rawReplies.length === 0) {
    return base
  }
  const baseBytes = Buffer.byteLength(JSON.stringify(base), 'utf8')
  const replies = fitRepliesToBudget(
    rawReplies,
    TRANSCRIPT_REPLIES_PAYLOAD_CAP_BYTES - baseBytes - REPLIES_FIELD_OVERHEAD_BYTES
  )
  return replies.length > 0 ? { ...base, replies } : base
}
