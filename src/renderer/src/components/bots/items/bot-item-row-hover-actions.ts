export const BOT_ITEM_ROW_ACTION_OVERLAY =
  'absolute right-1 top-0.5 items-center bg-[linear-gradient(to_right,transparent,var(--accent)_16px)] pl-[18px]'

/** Shown on hover or keyboard focus. Hidden by opacity, not `display:none`, so Tab can move from the title
 *  to them. Taps pass through while hidden, since a touch has no hover to reveal them first. */
export const BOT_ITEM_ROW_HOVER_ACTIONS = `${BOT_ITEM_ROW_ACTION_OVERLAY} flex pointer-events-none opacity-0 group-hover/item:pointer-events-auto group-hover/item:opacity-100 group-has-[:focus-visible]/item:pointer-events-auto group-has-[:focus-visible]/item:opacity-100`

/** The focused title's ring, around the whole row: on the title itself the actions would cut it off. */
export const BOT_ITEM_ROW_FOCUS_RING =
  'has-[>button:focus-visible]:ring-1 has-[>button:focus-visible]:ring-ring has-[>button:focus-visible]:ring-inset'
