// Not in Paper: the phone terminal's toolbar pill. Its items are Paper's 44 controls (24 icons in a
// 44 slot), inset 4 inside a 1 pt separator edge.
export const TOOLBAR_ITEM_SIZE = 44
const TOOLBAR_EDGE = 1
const TOOLBAR_INSET = 4
export const TOOLBAR_HEIGHT = TOOLBAR_ITEM_SIZE + 2 * (TOOLBAR_INSET + TOOLBAR_EDGE)
/** The pill's inset from the screen sides: Paper's screen margin. */
export const TOOLBAR_MARGIN = 16
export const TOOLBAR_LEADING_OFFSET = TOOLBAR_MARGIN + TOOLBAR_EDGE + TOOLBAR_INSET
/** The gap between the pill and what floats above it (the D-pad). */
export const TOOLBAR_GAP = 8

/** A D-pad key: a 44 pt touch target, as the HIG asks of every control. */
export const DIRECTION_PAD_KEY = 44
export const DIRECTION_PAD_GAP = 4
export const DIRECTION_PAD_WIDTH = 3 * DIRECTION_PAD_KEY + 2 * DIRECTION_PAD_GAP
const DIRECTION_PAD_HANDLE_HEIGHT = 28
/** The Shortcuts panel's inset: 28 corner − 12 = the keys' 16 card radius (Paper's concentric rule). */
export const PANEL_PADDING = 12
export const PANEL_GAP = 8

export const DIRECTION_PAD_HEIGHT =
  DIRECTION_PAD_HANDLE_HEIGHT + DIRECTION_PAD_GAP + 3 * DIRECTION_PAD_KEY + 2 * DIRECTION_PAD_GAP
