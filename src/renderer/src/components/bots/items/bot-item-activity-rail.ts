// The line joining an Activity's entries runs from its first entry's mark to its last one's. The last
// mark in the list wins the end's name, so an entry that isn't shown never has to be counted.
/** On each entry's icon or card. */
export const BOT_ITEM_RAIL_MARK =
  '[anchor-name:--item-rail-end] group-first/item-rail-slot:[anchor-name:--item-rail-start,--item-rail-end]'
/** On an entry that keeps its room but shows nothing. */
export const BOT_ITEM_RAIL_UNMARKED = '[anchor-scope:all]'
/** On each entry's slot. */
export const BOT_ITEM_RAIL_SLOT = 'group/item-rail-slot'
// Without anchors (an older browser on the web), it runs the list's height.
export const BOT_ITEM_RAIL =
  'before:absolute before:inset-y-2.5 before:left-[25.5px] before:w-px before:bg-foreground/12 supports-[top:anchor(top)]:before:top-[anchor(--item-rail-start_bottom,10px)] supports-[top:anchor(top)]:before:bottom-[anchor(--item-rail-end_top,10px)]'
