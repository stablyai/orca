import type { Terminal } from '@xterm/xterm'

type CellSizeSource = Pick<Terminal, 'dimensions' | 'element'>

// xterm rounds css.canvas to the nearest pixel; the epsilon absorbs float error.
const CSS_CANVAS_ROUNDING_SLACK = 0.5 + 1e-6

/** Use cell size independent of current columns: xterm’s rounded canvas-width/cols ratio shifts with the source grid, proposing 51 from 75 cols but 52 from 52 in the same box. */
export function readTerminalStableCellSize(
  terminal: CellSizeSource,
  options?: { asWebgl?: boolean }
): { width: number; height: number } | null {
  const dimensions = terminal.dimensions
  if (!dimensions) {
    return null
  }
  const { device, css } = dimensions
  const dpr = terminal.element?.ownerDocument.defaultView?.devicePixelRatio || 1
  // WebGL floors the cell width that the DOM renderer keeps fractional; every other metric agrees.
  const width = (options?.asWebgl ? Math.floor(device.cell.width) : device.cell.width) / dpr
  const height = device.cell.height / dpr
  // css.canvas = round(device.canvas / rendererDpr); a wider gap means the renderer missed this DPR, so use its css.cell (#52911).
  const rendererDprCurrent =
    Math.abs(device.canvas.width / dpr - css.canvas.width) <= CSS_CANVAS_ROUNDING_SLACK &&
    Math.abs(device.canvas.height / dpr - css.canvas.height) <= CSS_CANVAS_ROUNDING_SLACK
  if (width > 0 && height > 0 && rendererDprCurrent) {
    return { width, height }
  }
  return css.cell.width > 0 && css.cell.height > 0
    ? { width: css.cell.width, height: css.cell.height }
    : null
}
