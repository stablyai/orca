import type { BotItem } from '../../../../../shared/bots/bot-items'

export const BOT_ITEM_ROW_ACTION_OVERLAY =
  'absolute right-1 top-0.5 items-center bg-[linear-gradient(to_right,transparent,var(--accent)_16px)] pl-[18px]'

/** Shown on hover or keyboard focus. Hidden by opacity, not `display:none`, so Tab can move from the title
 *  to them. Taps pass through while hidden, since a touch has no hover to reveal them first. */
export const BOT_ITEM_ROW_HOVER_ACTIONS = `${BOT_ITEM_ROW_ACTION_OVERLAY} flex pointer-events-none opacity-0 group-hover/item:pointer-events-auto group-hover/item:opacity-100 group-has-[:focus-visible]/item:pointer-events-auto group-has-[:focus-visible]/item:opacity-100`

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
