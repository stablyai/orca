import type { Terminal } from '@xterm/xterm'

export type PaneCellMeasurement = 'dom' | 'webgl' | 'hidden-webgl' | 'prewarm'

type CellSizeSource = Pick<Terminal, 'dimensions' | 'element'> & {
  _core?: { _charSizeService?: { width: number; height: number } }
  options?: Pick<Terminal['options'], 'lineHeight'>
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
  if (mode === 'webgl' || mode === 'hidden-webgl') {
    // A detached DOM renderer can have a third scale after a monitor change and eviction.
    if (!current || (mode === 'hidden-webgl' && lastFitDpr && lastFitDpr !== dpr)) {
      const measured = core?._charSizeService
      const scale = current ? dpr : measured?.width && device.char?.width / measured.width
      if (measured?.width && scale && (current || matchesRendererDpr(dimensions, scale))) {
        const prior = mode === 'hidden-webgl' ? (lastFitDpr ?? scale) : scale
        const spacing = Math.round(deviceWidth - device.char.width)
        const width = (Math.floor(measured.width * prior) + spacing) / prior
        const lineHeight = terminal.options?.lineHeight
        const height =
          measured.height && lineHeight
            ? Math.floor(Math.ceil(measured.height * prior) * lineHeight) / prior
            : device.cell.height / scale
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
