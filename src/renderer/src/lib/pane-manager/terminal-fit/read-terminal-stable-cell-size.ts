import type { Terminal } from '@xterm/xterm'

export type PaneCellMeasurement = 'dom' | 'webgl' | 'pending-webgl' | 'hidden-webgl' | 'prewarm'

type CellSizeSource = Pick<Terminal, 'dimensions' | 'element'> & {
  _core?: { _charSizeService?: { width: number; height: number } }
  options?: Pick<Terminal['options'], 'lineHeight' | 'letterSpacing'>
}

// xterm rounds css.canvas to the nearest pixel; the epsilon absorbs float error.
const CSS_CANVAS_ROUNDING_SLACK = 0.5 + 1e-6

// xterm uses css.canvas = round(device.canvas / rendererDpr) on both axes.
export function matchesRendererDpr(
  { device, css }: NonNullable<CellSizeSource['dimensions']>,
  dpr: number
): boolean {
  return (
    Math.abs(device.canvas.width / dpr - css.canvas.width) <= CSS_CANVAS_ROUNDING_SLACK &&
    Math.abs(device.canvas.height / dpr - css.canvas.height) <= CSS_CANVAS_ROUNDING_SLACK
  )
}

/** Use cell size independent of current columns: xterm’s rounded canvas-width/cols ratio shifts with the source grid, proposing 51 from 75 cols but 52 from 52 in the same box. */
export function readTerminalStableCellSize(
  terminal: CellSizeSource,
  mode?: PaneCellMeasurement,
  lastFitDpr?: number
): { width: number; height: number } | null {
  const dimensions = terminal.dimensions
  if (!dimensions) {
    return null
  }
  const { device, css } = dimensions
  const dpr = terminal.element?.ownerDocument.defaultView?.devicePixelRatio || 1
  const current = matchesRendererDpr(dimensions, dpr)
  const core = terminal._core
  let deviceWidth = device.cell.width
  if (mode === 'pending-webgl' || mode === 'hidden-webgl') {
    // A pending WebGL renderer uses the window scale. A hidden pane keeps the PTY’s last fitted scale.
    const scale = mode === 'hidden-webgl' ? lastFitDpr : dpr
    if (scale && (!current || scale !== dpr)) {
      const measured = core?._charSizeService
      if (measured?.width && measured.height) {
        // Match WebglRenderer._updateDimensions even if the fallback renderer missed a scale change.
        const spacing = Math.round(terminal.options?.letterSpacing ?? 0)
        const lineHeight = terminal.options?.lineHeight ?? 1
        const width = (Math.floor(measured.width * scale) + spacing) / scale
        const height = Math.floor(Math.ceil(measured.height * scale) * lineHeight) / scale
        if (width > 0 && height > 0) {
          return { width, height }
        }
      }
    }
    deviceWidth = Math.floor(deviceWidth)
  } else if (mode === 'prewarm') {
    // A WebGL lease rounds the current font's advance down. Restore the DOM fraction only for that font.
    const measured = (core?._charSizeService?.width ?? 0) * dpr
    if (measured > 0 && Math.floor(measured) === device.char?.width) {
      deviceWidth += measured - device.char.width
    }
  }
  const width = deviceWidth / dpr
  const height = device.cell.height / dpr
  // Fall back to CSS when the renderer scale cannot be verified (#52911).
  if (width > 0 && height > 0 && current) {
    return { width, height }
  }
  return css.cell.width > 0 && css.cell.height > 0
    ? { width: css.cell.width, height: css.cell.height }
    : null
}
