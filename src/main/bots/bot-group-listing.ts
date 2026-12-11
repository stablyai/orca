import {
  botGroupCompletedReply,
  botGroupTurnReplyText,
  type BotGroup,
  type BotGroupMessage,
  type BotGroupReplyPreview
} from '../../shared/bots/bot-group'
import { BotGroupMessageSchema } from '../../shared/bots/bot-group-schema'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import type { BotGroupReplyPreviewRow } from '../runtime/orchestration/db/bot-groups/bot-group-reply-previews-db'

type ReplyCandidate = BotGroupReplyPreview

function previewKey(preview: ReplyCandidate): string {
  return JSON.stringify([preview.source === 'mail' ? preview.environmentId : null, preview.botId])
}

function keepPreview(byBot: Map<string, ReplyCandidate>, preview: ReplyCandidate): void {
  const text = sliceAtCodeUnitLimit(preview.text.replace(/\s+/g, ' ').trim(), 500)
  if (!text) {
    return
  }
  const key = previewKey(preview)
  const previous = byBot.get(key)
  const laterMail =
    previous?.source === 'mail' &&
    preview.source === 'mail' &&
    preview.at !== null &&
    preview.at === previous.at &&
    (preview.receivedSequence ?? -Infinity) > (previous.receivedSequence ?? -Infinity)
  if (!previous || (previous.at ?? -Infinity) < (preview.at ?? -Infinity) || laterMail) {
    byBot.set(key, { ...preview, text })
  }
}

function keepLatestReplies(byBot: Map<string, ReplyCandidate>, message: BotGroupMessage): void {
  for (const turn of message.turns) {
    if (turn.error || turn.revoked) {
      continue
    }
    const frozen =
      turn.reply !== null &&
      turn.frozenItems &&
      (turn.reply === undefined || turn.replyAt === undefined || turn.replyMessageId === undefined)
        ? botGroupCompletedReply(turn.frozenItems)
        : null
    const nativeReply = turn.reply === undefined ? (frozen?.text ?? null) : turn.reply
    const hasNativeReply = Boolean(botGroupTurnReplyText(nativeReply, undefined)?.trim())
    const reply = botGroupTurnReplyText(nativeReply, turn.answer)
    if (!reply) {
      continue
    }
    const nativeAt = turn.replyAt ?? frozen?.completedAt ?? null
    const answerAt = turn.answer?.trim() ? (turn.answerAt ?? null) : null
    const at = hasNativeReply
      ? nativeAt !== null && answerAt !== null
        ? Math.max(nativeAt, answerAt)
        : (nativeAt ?? answerAt)
      : answerAt
    const replyMessageId = hasNativeReply
      ? (turn.replyMessageId ?? frozen?.messageId)
      : `${turn.operationId}:answer`
    keepPreview(byBot, {
      source: 'turn',
      botId: turn.botId,
      messageId: message.id,
      sequence: message.sequence,
      operationId: turn.operationId,
      ...(replyMessageId ? { replyMessageId } : {}),
      text: reply,
      at
    })
  }
  for (const ask of message.remoteAsks ?? []) {
    if (ask.reply?.kind !== 'answer') {
      continue
    }
    keepPreview(byBot, {
      source: 'mail',
      botId: ask.botId,
      environmentId: ask.environmentId,
      messageId: message.id,
      sequence: message.sequence,
      requestId: ask.requestId,
      ...(ask.reply.messageId ? { replyMessageId: ask.reply.messageId } : {}),
      ...(ask.reply.receivedSequence !== undefined
        ? { receivedSequence: ask.reply.receivedSequence }
        : {}),
      text: ask.reply.text,
      at: ask.reply.receivedAt ?? null
    })
  }
}

/** Caches per-group main-timeline bot reply previews in memory; invalidated when a group's
 *  main-timeline message is added, updated, or deleted. */
export class BotGroupListing {
  private readonly previews = new Map<string, BotGroupReplyPreview[]>()

  missingPreviews(groups: readonly BotGroup[]): string[] {
    return groups.filter((group) => !this.previews.has(group.id)).map((group) => group.id)
  }

  delete(groupId: string): void {
    this.previews.delete(groupId)
  }

  invalidate(
    message: Pick<BotGroupMessage, 'id' | 'groupId' | 'threadId' | 'turns' | 'remoteAsks'>
  ): void {
    if (message.threadId) {
      return
    }
    if (
      message.turns.some((turn) => turn.reply || turn.answer || turn.frozenItems) ||
      message.remoteAsks?.some((ask) => ask.reply?.kind === 'answer') ||
      this.previews.get(message.groupId)?.some((reply) => reply.messageId === message.id)
    ) {
      this.previews.delete(message.groupId)
    }
  }

  decorate(
    groups: readonly BotGroup[],
    rows: readonly BotGroupReplyPreviewRow[],
    missing: readonly string[]
  ): BotGroup[] {
    if (missing.length > 0) {
      const byGroup = new Map<string, Map<string, ReplyCandidate>>()
      for (const groupId of missing) {
        byGroup.set(groupId, new Map())
      }
      for (const row of rows) {
        const byBot = byGroup.get(row.group_id)
        if (!byBot) {
          continue
        }
        try {
          const parsed = BotGroupMessageSchema.safeParse({
            ...JSON.parse(row.record),
            sequence: row.sequence
          })
          if (parsed.success && !parsed.data.threadId) {
            keepLatestReplies(byBot, parsed.data)
          }
        } catch {
          // Ignore malformed rows so one damaged post never hides the group listing.
        }
      }
      for (const [groupId, byBot] of byGroup) {
        this.previews.set(groupId, [...byBot.values()])
      }
    }
    return groups.map((group) => {
      const replyPreviews = this.previews.get(group.id)
      return replyPreviews?.length ? { ...group, replyPreviews } : group
    })
  }
}
