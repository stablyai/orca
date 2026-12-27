import { appWindowFocusRank, appWindows, type AppWindowEntry } from '../app-window-registry'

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
  if (hits.length === 0) {
    return null
  }
  if (hits.length === 1) {
    return hits[0].trust === 'full' ? hits[0].windowKey : source.windowKey
  }
  // Resolve overlapping candidates by Orca's observed focus order; if undecided, cancel silently.
  let winner: AppWindowEntry | null = null
  let maxRank = 0
  let tied = false
  for (const hit of hits) {
    const rank = appWindowFocusRank(hit)
    if (rank > maxRank) {
      maxRank = rank
      winner = hit
      tied = false
    } else if (rank > 0 && rank === maxRank) {
      tied = true
    }
  }
  if (!winner || tied) {
    return source.windowKey
  }
  return winner.trust === 'full' ? winner.windowKey : source.windowKey
}
