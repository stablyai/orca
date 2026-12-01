export const BOT_ITEM_ROW_ACTION_OVERLAY =
  'absolute right-1 top-0.5 items-center bg-[linear-gradient(to_right,transparent,var(--accent)_16px)] pl-[18px]'

export const BOT_ITEM_ROW_HOVER_ACTIONS = `${BOT_ITEM_ROW_ACTION_OVERLAY} hidden group-has-[:focus-visible]/item:flex group-hover/item:flex`

/** Hidden like the hover actions, but still laid out, so Tab can move from the row's title to them:
 *  `display:none` makes them unfocusable the moment the title blurs. Clicks pass through while hidden,
 *  and `:focus-within` keeps them visible when focus returns to an action after a pointer dialog Cancel. */
export const BOT_ITEM_ROW_TABBABLE_ACTIONS = `${BOT_ITEM_ROW_ACTION_OVERLAY} flex pointer-events-none opacity-0 focus-within:pointer-events-auto focus-within:opacity-100 group-has-[:focus-visible]/item:pointer-events-auto group-has-[:focus-visible]/item:opacity-100 group-hover/item:pointer-events-auto group-hover/item:opacity-100 has-[[data-state=open]]:pointer-events-auto has-[[data-state=open]]:opacity-100`
