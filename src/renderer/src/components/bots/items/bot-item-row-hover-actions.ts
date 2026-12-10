import type { BotItem } from '../../../../../shared/bots/bot-items'

export const BOT_ITEM_ROW_ACTION_OVERLAY =
  'absolute right-1 top-0.5 items-center bg-[linear-gradient(to_right,transparent,var(--accent)_16px)] pl-[18px]'

export const BOT_ITEM_ROW_HOVER_ACTIONS = `${BOT_ITEM_ROW_ACTION_OVERLAY} hidden group-has-[:focus-visible]/item:flex group-hover/item:flex`

/** Whether a list row still has an unanswered Needs-you question that quick-ticking would discard (#63155). */
export function hasUnansweredItemQuestion(
  item: Pick<BotItem, 'status' | 'question' | 'waitingAsk'>
): boolean {
  if (item.status !== 'needs_you') {
    return false
  }
  if (item.waitingAsk !== undefined) {
    return Boolean(item.waitingAsk)
  }
  return item.question !== null
}

/** Open items without an unanswered Needs-you question can be marked Done directly from the list row. */
export function canQuickCompleteNeedsYouItem(
  item: Pick<BotItem, 'status' | 'question' | 'waitingAsk'>
): boolean {
  return item.status !== 'done' && item.status !== 'canceled' && !hasUnansweredItemQuestion(item)
}
