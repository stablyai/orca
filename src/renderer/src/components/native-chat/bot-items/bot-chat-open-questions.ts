// Live open-question items for a bot chat's running pill and popover. Only items that are
// Needs you (not snoozed) and carry an unanswered structured question appear here; look-only
// Needs you items with no question stay on the Items page.
import {
  botItemActivityAt,
  isBotItemSnoozed,
  type BotItem,
  type BotItemEvent
} from '../../../../../shared/bots/bot-items'
import { botItemQuestionLine, type BotItemAsk } from '../../../../../shared/bots/bot-item-ask'
import type { BotItemActivityEntry } from '../../../../../shared/bots/bot-item-activity'

export function isBotItemOpenQuestion(item: BotItem, now: number): boolean {
  return (
    item.status === 'needs_you' &&
    !isBotItemSnoozed(item, now) &&
    (item.question?.decisions?.length ?? 0) > 0
  )
}

/** Open, unanswered question items ordered newest activity first (tie-break by item number). */
export function botChatOpenQuestionItems(items: readonly BotItem[], now: number): BotItem[] {
  return items
    .filter((item) => isBotItemOpenQuestion(item, now))
    .sort((a, b) => botItemActivityAt(b, now) - botItemActivityAt(a, now) || b.number - a.number)
}

export function botChatOpenQuestionPillText(item: BotItem): string {
  const firstDecision = item.question?.decisions?.[0]?.question
  return botItemQuestionLine(
    firstDecision ?? item.question?.gist ?? item.question?.text ?? item.title
  )
}

/** 1–99 as digits, 100 or more as "99+". */
export function botChatOpenQuestionCountLabel(count: number): string {
  return count >= 100 ? '99+' : String(count)
}

export type BotChatOpenQuestionCommentEntry = Pick<
  Extract<BotItemActivityEntry, { kind: 'comment' }>,
  'event' | 'replyTo' | 'answers' | 'byOrder' | 'ended' | 'beside'
> & { waiting?: boolean }

/** Reconstructs the ask comment entry from the item's live summary so the popover paints with zero
 *  loading flash while `showBotItem` fetches the full event page. */
export function botChatOpenQuestionFallbackEntry(
  item: BotItem
): BotChatOpenQuestionCommentEntry | null {
  const question = item.question
  const decisions = question?.decisions
  if (!question || !decisions || decisions.length === 0) {
    return null
  }
  const firstHead = decisions.length > 1 ? `1. ${decisions[0]!.question}` : decisions[0]!.question
  const cut = question.text.indexOf(firstHead)
  const context = cut > 0 ? question.text.slice(0, cut).trim() : (question.gist ?? '')
  const ask: BotItemAsk = {
    ...(context ? { context } : {}),
    questions: decisions.map((decision) => {
      const recommended = decision.replies.findIndex((reply) => reply.recommended)
      return {
        prompt: decision.question,
        options: decision.replies.map((reply) => ({
          label: reply.label,
          ...(reply.detail ? { detail: reply.detail } : {})
        })),
        ...(recommended !== -1 ? { recommended } : {}),
        ...(decision.multi ? { multi: true } : {})
      }
    })
  }
  const event: BotItemEvent = {
    id: question.eventId,
    kind: 'commented',
    actor: { kind: 'bot', botId: item.owner.botId, chatId: item.chat.id },
    data: { text: question.text, ask },
    at: item.lastActivityAt
  }
  return {
    event,
    replyTo: undefined,
    waiting: true
  }
}
