/**
 * Columns a terminal would show at another font size, computed the way xterm does instead of switching
 * the live terminal's font to find out (each switch re-measures, resizes the WebGL canvas and redraws).
 */

/** The parts of an xterm the prediction reads; a real Terminal has them all. */
export type PredictableTerminal = {
  element?: HTMLElement
  dimensions?: { css: { cell: { width: number } } }
  options: {
    fontSize?: number
    fontFamily?: string
    letterSpacing?: number
    scrollback?: number
    scrollbar?: { showScrollbar?: boolean; width?: number }
  }
}

// xterm's fit addon: two columns at least, and a 14 px scrollbar unless scrollback or the bar is off.
const MINIMUM_COLS = 2
const DEFAULT_SCROLL_BAR_WIDTH = 14

const charWidthCache = new Map<string, number>()
let measuringContext: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null = null

function context(): CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null {
  if (!measuringContext) {
    measuringContext =
      typeof OffscreenCanvas === 'function'
        ? new OffscreenCanvas(1, 1).getContext('2d')
        : (globalThis.document?.createElement('canvas').getContext('2d') ?? null)
  }
  return measuringContext
}

/** xterm's character width (its text-metrics measure of "W"), cached per font, size and pixel ratio. */
function charWidth(fontFamily: string, size: number, dpr: number): number | null {
  const key = `${fontFamily}\u0000${size}\u0000${dpr}`
  const cached = charWidthCache.get(key)
  if (cached !== undefined) {
    return cached
  }
  const ctx = context()
  if (!ctx) {
    return null
  }
  ctx.font = `${size}px ${fontFamily}`
  const width = ctx.measureText('W').width
  charWidthCache.set(key, width)
  return width
}

/** The WebGL renderer's cell: whole device pixels plus letter spacing, back in CSS pixels. */
function cellWidth(terminal: PredictableTerminal, size: number, dpr: number): number | null {
  const width = charWidth(terminal.options.fontFamily ?? 'monospace', size, dpr)
  if (!width) {
    return null
  }
  return (Math.floor(width * dpr) + Math.round(terminal.options.letterSpacing ?? 0)) / dpr
}

/** The fit addon's available width: the parent's width less the element's padding and the scrollbar. */
function availableWidth(terminal: PredictableTerminal): number | null {
  const element = terminal.element
  const parent = element?.parentElement
  if (!element || !parent) {
    return null
  }
  const parentWidth = Math.max(0, Number.parseInt(getComputedStyle(parent).width, 10) || 0)
  const style = getComputedStyle(element)
  const padding =
    (Number.parseInt(style.paddingLeft, 10) || 0) + (Number.parseInt(style.paddingRight, 10) || 0)
  const scrollbar =
    terminal.options.scrollback === 0 || terminal.options.scrollbar?.showScrollbar === false
      ? 0
      : (terminal.options.scrollbar?.width ?? DEFAULT_SCROLL_BAR_WIDTH)
  return parentWidth - padding - scrollbar
}

/**
 * A column predictor for the terminal, or null when it can't be trusted: the prediction must reproduce
 * the current size's real cell width and column count exactly, else callers measure the live terminal.
 */
export function createColumnPredictor(
  terminal: PredictableTerminal,
  currentCols: number
): ((size: number) => number) | null {
  const current = terminal.options.fontSize
  const realCell = terminal.dimensions?.css.cell.width
  const available = availableWidth(terminal)
  const dpr = globalThis.devicePixelRatio || 1
  if (!current || !realCell || available === null) {
    return null
  }
  const predict = (size: number): number | null => {
    const cell = cellWidth(terminal, size, dpr)
    return cell ? Math.max(MINIMUM_COLS, Math.floor(available / cell)) : null
  }
  if (cellWidth(terminal, current, dpr) !== realCell || predict(current) !== currentCols) {
    return null
  }
  return (size) => predict(size) ?? 0
}
