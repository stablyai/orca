// The few values list primitives need (disclosure chevrons, AutoHeight), kept apart from the rest of
// the motion system so they don't carry it into every chunk a list rides in.

// iOS's sheet curve: a quick start that settles gently, so a sheet arrives without a hard stop.
// Also the side panel, content resizes and list inserts/removals.
export const SHEET_CURVE = [0.32, 0.72, 0, 1] as const

/** Content that grows or shrinks (AutoHeight, disclosure chevrons, composer, prompt slot). */
export const CONTENT_RESIZE_MS = 250

/**
 * Reduce Motion swaps every slide and scale (sheets, the side panel, page pushes, in-sheet pages,
 * menus) for a cross-fade in place, like iOS; a swipe-away still follows the finger and then fades.
 */
export const REDUCED_MOTION_FADE_MS = 200
