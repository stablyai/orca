import { appWindows, type AppWindowEntry } from '../app-window-registry'

export function resolveWindowDropTarget(
  source: AppWindowEntry | null,
  x: number,
  y: number
): string | null {
  if (!source || !Number.isFinite(x) || !Number.isFinite(y)) {
    throw new Error('Invalid window drop')
  }
  const hits = appWindows().filter(({ window, windowKey }) => {
    if (
      windowKey === source.windowKey ||
      window.isDestroyed() ||
      window.isMinimized() ||
      window.isVisible() !== source.window.isVisible()
    ) {
      return false
    }
    const bounds = window.getBounds()
    return (
      x >= bounds.x && x < bounds.x + bounds.width && y >= bounds.y && y < bounds.y + bounds.height
    )
  })
  // Overlapping windows have no portable stacking order. Cancel ambiguous drops.
  if (hits.length === 0) {
    return null
  }
  return hits.length === 1 && hits[0].trust === 'full' ? hits[0].windowKey : source.windowKey
}
