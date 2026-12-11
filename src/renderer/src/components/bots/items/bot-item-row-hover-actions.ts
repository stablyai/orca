export const BOT_ITEM_ROW_ACTION_OVERLAY =
  'absolute right-1 top-0.5 items-center bg-[linear-gradient(to_right,transparent,var(--accent)_16px)] pl-[18px]'

/** Shown on hover or keyboard focus. Hidden by opacity, not `display:none`, so Tab can move from the title
 *  to them; `focus-within` keeps a focused action visible after the pointer leaves. Taps pass through while
 *  hidden, since a touch has no hover to reveal them first. */
export const BOT_ITEM_ROW_HOVER_ACTIONS = `${BOT_ITEM_ROW_ACTION_OVERLAY} flex pointer-events-none opacity-0 group-hover/item:pointer-events-auto group-hover/item:opacity-100 group-has-[:focus-visible]/item:pointer-events-auto group-has-[:focus-visible]/item:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100`
