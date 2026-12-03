import { spacing } from '../../../theme/mobile-theme'
import type { TerminalKeyboardAvoidanceMetrics } from '../../webview/terminal-webview-contract'
import {
  PHONE_BAR_GAP,
  PHONE_BAR_KEY_SIZE,
  PHONE_BAR_PADDING,
  PHONE_DOCK_BORDER_WIDTH,
  PHONE_DOCK_HEADING_GAP,
  PHONE_DOCK_HEADING_HEIGHT,
  PHONE_DOCK_PADDING,
  TERMINAL_KEY_FONT_SIZE
} from './terminal-dock-styles'

/** The open keys' tallest height; past it they scroll. */
export const PHONE_DOCK_MAX_HEIGHT = 445
// The pinned grid and the first Keys row each need their heading and padding.
export const PHONE_DOCK_MIN_HEIGHT =
  PHONE_DOCK_BORDER_WIDTH +
  2 * (2 * PHONE_DOCK_PADDING + PHONE_DOCK_HEADING_HEIGHT + PHONE_DOCK_HEADING_GAP) +
  4 * PHONE_BAR_KEY_SIZE +
  2 * PHONE_BAR_GAP
// Even without Delete, the five primary controls need more width than the shortcut grid.
export const PHONE_DOCK_MIN_WIDTH =
  5 * PHONE_BAR_KEY_SIZE + 4 * PHONE_BAR_GAP + 2 * PHONE_BAR_PADDING
// The terminal keeps at least this many rows of output in view above the open keys.
const KEPT_TERMINAL_ROWS = 3
// A terminal that hasn't reported its row pitch yet: about one row of 13 pt mono.
const FALLBACK_ROW_PITCH = 18

export function phoneDockOptionalKeyTypography(fontScale: number) {
  const renderedScale = Math.min(Math.max(1, fontScale), 1.5)
  return { renderedScale, fontSize: TERMINAL_KEY_FONT_SIZE * renderedScale }
}

/**
 * How tall the open keys may be: what the terminal has above the keyboard (the dock's own row and
 * field sit below the terminal's frame, and the keyboard lift already excludes the bottom safe
 * area), less a few rows of output, capped. Null unless the pinned grid and scroll viewport fit.
 */
export function phoneDockHeight({
  terminalHeight,
  keyboardLift,
  metrics
}: {
  terminalHeight: number
  keyboardLift: number
  metrics: TerminalKeyboardAvoidanceMetrics | undefined
}): number | null {
  if (terminalHeight <= 0) {
    return null
  }
  const rowPitch =
    metrics?.rowPitch ?? (metrics && metrics.rows > 0 ? terminalHeight / metrics.rows : 0)
  const kept = KEPT_TERMINAL_ROWS * (rowPitch > 0 ? rowPitch : FALLBACK_ROW_PITCH)
  const room = Math.floor(terminalHeight - keyboardLift - kept)
  return room >= PHONE_DOCK_MIN_HEIGHT ? Math.min(PHONE_DOCK_MAX_HEIGHT, room) : null
}

// Mono key labels run about 0.6 em a character; 13 pt at the default text size.
const KEY_LABEL_CHARACTER_WIDTH = 8
const KEY_LABEL_PADDING = 2 * spacing.sm

/**
 * Columns for a grid of keys: up to `columns`, but fewer where the longest label at the current
 * text size wouldn't fit its key, so labels wrap to rows instead of shrinking or cutting short.
 */
export function phoneDockColumns({
  columns,
  width,
  gap,
  longestLabel,
  fontScale
}: {
  columns: number
  width: number
  gap: number
  longestLabel: number
  fontScale: number
}): number {
  const keyWidth = Math.max(
    PHONE_BAR_KEY_SIZE,
    longestLabel * KEY_LABEL_CHARACTER_WIDTH * Math.max(1, fontScale) + KEY_LABEL_PADDING
  )
  const fit = Math.floor((width + gap) / (keyWidth + gap))
  return Math.max(1, Math.min(columns, fit))
}
