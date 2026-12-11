export const BOT_ITEM_ROW_ACTION_OVERLAY =
  'absolute right-1 top-0.5 items-center bg-[linear-gradient(to_right,transparent,var(--accent)_16px)] pl-[18px]'

/** Shown on hover or keyboard focus. Hidden by opacity, not `display:none`, so Tab can move from the title
 *  to them; `focus-within` keeps a focused action visible after the pointer leaves. */
export const BOT_ITEM_ROW_HOVER_ACTIONS = `${BOT_ITEM_ROW_ACTION_OVERLAY} flex opacity-0 group-hover/item:opacity-100 group-has-[:focus-visible]/item:opacity-100 focus-within:opacity-100`
