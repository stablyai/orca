import {
  MIN_PANEL_HEIGHT,
  MIN_PANEL_WIDTH,
  PANEL_EDGE_MARGIN,
  TITLEBAR_SAFE_TOP,
  clampValue,
  getViewport,
  type FloatingTerminalPanelBounds
} from './floating-terminal-panel-bounds'

export type FloatingTerminalResizeEdge = 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'sw' | 'se'

// Uses the same limits as clampFloatingTerminalBounds so the later clamp never shifts the opposite edge.
export function resizeFloatingTerminalBounds(
  start: FloatingTerminalPanelBounds,
  edge: FloatingTerminalResizeEdge,
  dx: number,
  dy: number
): FloatingTerminalPanelBounds {
  const viewport = getViewport()
  const right = start.left + start.width
  const bottom = start.top + start.height
  const next = { ...start }
  if (edge.includes('w')) {
    next.left = clampValue(start.left + dx, PANEL_EDGE_MARGIN, right - MIN_PANEL_WIDTH)
    next.width = right - next.left
  } else if (edge.includes('e')) {
    const maxWidth = viewport.width - PANEL_EDGE_MARGIN - start.left
    next.width = Math.max(MIN_PANEL_WIDTH, Math.min(start.width + dx, maxWidth))
  }
  if (edge.includes('n')) {
    next.top = clampValue(start.top + dy, TITLEBAR_SAFE_TOP, bottom - MIN_PANEL_HEIGHT)
    next.height = bottom - next.top
  } else if (edge.includes('s')) {
    const maxHeight = viewport.height - PANEL_EDGE_MARGIN - start.top
    next.height = Math.max(MIN_PANEL_HEIGHT, Math.min(start.height + dy, maxHeight))
  }
  return next
}
