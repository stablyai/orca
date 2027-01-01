// The line joining an Activity's entries. Each entry draws its own two pieces, over and under its icon
// or card; its slot says which: none over the first entry, none under the last one shown.
const PIECES =
  'before:pointer-events-none before:absolute before:w-px before:bg-foreground/12 before:opacity-[var(--item-rail-over,0)] after:pointer-events-none after:absolute after:w-px after:bg-foreground/12 after:opacity-[var(--item-rail-under,0)] after:transition-opacity after:duration-[var(--item-rail-fade,0ms)] motion-reduce:after:transition-none'

/** On a line entry's row, which cuts its icon's pieces at the row's edges. */
export const BOT_ITEM_RAIL_ROW = 'overflow-y-clip'
export const BOT_ITEM_RAIL_ICON = `relative ${PIECES} before:bottom-full before:left-[9.5px] before:h-[100000px] after:top-full after:left-[9.5px] after:h-[100000px]`
/** On a card: its pieces fill its margins. */
export const BOT_ITEM_RAIL_CARD = `${PIECES} before:-top-1.5 before:left-[25.5px] before:h-1.5 after:-bottom-1.5 after:left-[25.5px] after:h-1.5`
/** On the gap an entry not drawn leaves: a card's pieces, inside it. */
export const BOT_ITEM_RAIL_GAP = `relative ${PIECES} before:top-0 before:left-[25.5px] before:h-1.5 after:bottom-0 after:left-[25.5px] after:h-1.5`

/** On an entry's slot: the entry before and after it are shown, so the line goes on that way. */
export const BOT_ITEM_RAIL_OVER = '[--item-rail-over:1]'
export const BOT_ITEM_RAIL_UNDER = '[--item-rail-under:1]'
/** On the entry before a waiting card: its lower piece comes and goes with that card. */
export const BOT_ITEM_RAIL_FADES = '[--item-rail-fade:240ms]'
