import type { TerminalKeyboardAvoidanceMetrics } from '../../webview/terminal-webview-contract'

/** The Shortcuts panel's tallest height; past it, it scrolls. */
const PHONE_DOCK_MAX_HEIGHT = 445
// The panel's frame, padding and heading, plus the three rows of named shortcuts (44 pt, 8 apart).
const PHONE_DOCK_MIN_HEIGHT = 8 + 2 + 2 * 12 + 26 + 3 * 44 + 2 * 8
// Two rows of named shortcuts; the rest scrolls.
const RAIL_PANEL_MIN_HEIGHT = 8 + 2 + 2 * 44 + 8
// The toolbar's own floor: the leading keys and actions, the mic and the keyboard key.
export const PHONE_DOCK_MIN_WIDTH = 296
// The terminal keeps at least this many rows of output in view above the open keys.
const KEPT_TERMINAL_ROWS = 3
// A terminal that hasn't reported its row pitch yet: about one row of 13 pt mono.
const FALLBACK_ROW_PITCH = 18

/**
 * How tall the open keys may be: what the terminal has above the keyboard (the dock's own row and
 * field sit below the terminal's frame, and the keyboard lift already excludes the bottom safe
 * area), less a few rows of output, capped. Null unless the pinned grid and scroll viewport fit.
 */
export function phoneDockHeight({
  terminalHeight,
  keyboardLift,
  metrics,
  besideRail = false
}: {
  terminalHeight: number
  keyboardLift: number
  metrics: TerminalKeyboardAvoidanceMetrics | undefined
  /** Beside the iPhone Duo's strip, where the field in view keeps the keyboard. */
  besideRail?: boolean
}): number | null {
  if (terminalHeight <= 0) {
    return null
  }
  const rowPitch =
    metrics?.rowPitch ?? (metrics && metrics.rows > 0 ? terminalHeight / metrics.rows : 0)
  const kept = KEPT_TERMINAL_ROWS * (rowPitch > 0 ? rowPitch : FALLBACK_ROW_PITCH)
  const room = Math.floor(terminalHeight - keyboardLift - kept)
  if (room >= PHONE_DOCK_MIN_HEIGHT) {
    return Math.min(PHONE_DOCK_MAX_HEIGHT, room)
  }
  const all = Math.floor(terminalHeight - keyboardLift)
  return besideRail && all >= RAIL_PANEL_MIN_HEIGHT ? Math.min(PHONE_DOCK_MIN_HEIGHT, all) : null
}
