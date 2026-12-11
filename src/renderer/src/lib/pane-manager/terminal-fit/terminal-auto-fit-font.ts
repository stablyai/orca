import type { TerminalAutoFitSettings } from '../../../../../shared/terminal/appearance/terminal-auto-fit-settings'
import { createColumnPredictor, type PredictableTerminal } from './terminal-font-columns-prediction'

/** The parts of an xterm and its managed pane auto-fit reads and writes. */
type AutoFitTerminal = PredictableTerminal
type AutoFitPane = {
  terminal: AutoFitTerminal
  container?: { clientWidth: number } | null
  fitAddon: { proposeDimensions(): { cols: number; rows: number } | undefined }
  /** Set while the WebGL renderer draws the pane; column prediction models its whole-pixel cells only. */
  webglAddon?: unknown
}

function proposedCols(pane: AutoFitPane): number | null {
  try {
    return pane.fitAddon.proposeDimensions()?.cols ?? null
  } catch {
    return null
  }
}

export type TerminalAutoFitConfig = {
  enabled: boolean
  minColumns: number
  minFontSize: number
}

export const DEFAULT_TERMINAL_AUTO_FIT: TerminalAutoFitConfig = {
  enabled: false,
  minColumns: 80,
  minFontSize: 9
}

let config = DEFAULT_TERMINAL_AUTO_FIT

/** Auto-fit is opt-in: it runs only when the setting is explicitly on. */
export function resolveTerminalAutoFitConfig(
  settings: TerminalAutoFitSettings
): TerminalAutoFitConfig {
  return {
    enabled: settings.terminalAutoFitFont === true,
    minColumns: settings.terminalAutoFitMinColumns ?? DEFAULT_TERMINAL_AUTO_FIT.minColumns,
    minFontSize: settings.terminalAutoFitMinFontSize ?? DEFAULT_TERMINAL_AUTO_FIT.minFontSize
  }
}

export function setTerminalAutoFitConfig(next: TerminalAutoFitConfig): void {
  config = next
}

/**
 * Font size for a pane, from the columns it really shows at each candidate whole-px size (`colsAt`):
 * the user's `base` size when that shows `minColumns`, else the largest size that does, never below
 * `minFontSize`. It shrinks only while the shown columns are short and grows only to a size measured to
 * fit, so at a fixed pane width it settles after one change and cannot flip between two sizes (cell
 * widths are whole device pixels, so columns do not scale with the font size). Whole px sizes keep the
 * WebGL glyph atlases to at most one per size between min and base.
 */
export function planAutoFitFontSize(args: {
  base: number
  current: number
  minColumns: number
  minFontSize: number
  /** Columns the pane shows at that font size; null when it cannot be measured. */
  colsAt: (size: number) => number | null
  /** False skips trying larger sizes (the pane width has not changed since the last try). */
  mayGrow: boolean
}): number {
  const { base, current, minColumns, minFontSize, colsAt, mayGrow } = args
  const floor = Math.min(base, minFontSize)
  const cols = colsAt(current)
  if (cols === null) {
    return current
  }
  const fits = (size: number): boolean => (colsAt(size) ?? 0) >= minColumns
  /** The largest size from `from` down to the floor that shows enough columns, else the floor. */
  const largestFitting = (from: number): number => sizesDownFrom(from, floor).find(fits) ?? floor
  // Below a raised minimum, or above the user's size: start again from the largest size allowed.
  if (current < floor || current > base) {
    return largestFitting(base)
  }
  // Short of columns: shrink to the largest smaller size that fits, never just a proportional guess.
  if (cols < minColumns && current > floor) {
    return largestFitting(wholeSizeBelow(current))
  }
  if (current >= base || !mayGrow) {
    return current
  }
  return sizesDownFrom(base, current).find(fits) ?? current
}

/** The next whole-px size below `size` (13.5 → 13, 14 → 13). */
function wholeSizeBelow(size: number): number {
  return Number.isInteger(size) ? size - 1 : Math.floor(size)
}

/** `top` itself (a user size may be fractional), then whole-px sizes below it, all above `bottom`. */
function sizesDownFrom(top: number, bottom: number): number[] {
  const sizes: number[] = []
  for (let size = top; size > bottom; size = wholeSizeBelow(size)) {
    sizes.push(size)
  }
  return sizes
}

type AutoFitState = {
  /** The user's size for this pane (settings, or its zoom), set by appearance. */
  base: number
  applied: number
  /** Zoomed with Cmd +/-: the user picked this pane's size, so auto-fit leaves it alone. */
  paused: boolean
  /** Pane width and limits when larger sizes were last tried; either changing allows another try. */
  grewAt: string | null
}
const states = new WeakMap<AutoFitTerminal, AutoFitState>()

function stateFor(terminal: AutoFitTerminal, base: number): AutoFitState {
  let state = states.get(terminal)
  if (!state) {
    state = { base, applied: base, paused: false, grewAt: null }
    states.set(terminal, state)
  }
  return state
}

/** What appearance should write for the user's size `base`: the fitted size while that base is unchanged. */
export function autoFitFontSizeFor(terminal: AutoFitTerminal, base: number): number {
  const state = stateFor(terminal, base)
  if (state.base !== base) {
    // A new user size (settings, zoom, reset) starts from itself; the next fit shrinks it if needed.
    state.base = base
    state.applied = base
    state.grewAt = null
  }
  return config.enabled && !state.paused ? state.applied : base
}

/** A Cmd +/- zoom pauses auto-fit for the pane until Cmd+0 resets it. */
export function setTerminalAutoFitPaused(terminal: AutoFitTerminal, paused: boolean): void {
  const state = stateFor(terminal, terminal.options.fontSize ?? 0)
  state.paused = paused
}

/** Called before a fit measures the pane; returns true when it changed the font size. */
export function applyTerminalAutoFitFont(pane: AutoFitPane): boolean {
  const terminal = pane.terminal
  const current = terminal.options.fontSize
  if (!current) {
    return false
  }
  const state = stateFor(terminal, current)
  if (!config.enabled || state.paused) {
    return false
  }
  const width = pane.container?.clientWidth ?? 0
  // Anything that changes how many columns a size shows allows another try at larger sizes.
  const { fontFamily, letterSpacing } = terminal.options
  const growKey = `${width}:${config.minColumns}:${config.minFontSize}:${fontFamily}:${letterSpacing}`
  const mayGrow = width > 0 && growKey !== state.grewAt
  const currentCols = proposedCols(pane)
  // Under WebGL, candidates are computed from font metrics and the live font changes once, to the size
  // chosen. The DOM renderer's fractional cells, or a computation that can't reproduce the current size
  // exactly, fall back to probing the terminal itself.
  const predict =
    currentCols === null || !pane.webglAddon ? null : createColumnPredictor(terminal, currentCols)
  const colsAt = (size: number): number | null => {
    if (size === current) {
      return currentCols
    }
    if (predict) {
      return predict(size)
    }
    if (terminal.options.fontSize !== size) {
      terminal.options.fontSize = size
    }
    return proposedCols(pane)
  }
  const target = planAutoFitFontSize({
    base: state.base,
    current,
    minColumns: config.minColumns,
    minFontSize: config.minFontSize,
    colsAt,
    mayGrow
  })
  if (mayGrow) {
    state.grewAt = growKey
  }
  if (terminal.options.fontSize !== target) {
    terminal.options.fontSize = target
  }
  state.applied = target
  return target !== current
}
