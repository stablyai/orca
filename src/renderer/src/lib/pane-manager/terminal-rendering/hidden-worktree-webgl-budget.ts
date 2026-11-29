// Keep the most recently used hidden terminal surfaces warm so switching within an active working
// set stays allocation-free, while bounding GPU Metal/WebGL drawing buffers across visited worktrees.
export const WARM_HIDDEN_WORKTREE_SURFACE_LIMIT = 8
export const COLD_HIDDEN_WORKTREE_RELEASE_DELAY_MS = 5 * 60_000

const hiddenSurfaces = new Map<Element, number>()

function pruneDisconnectedSurfaces(): void {
  for (const surface of hiddenSurfaces.keys()) {
    if (!surface.isConnected) {
      hiddenSurfaces.delete(surface)
    }
  }
}

export function noteWorktreeSurfaceVisibility(
  surface: Element | null,
  isWarmOrActive: boolean,
  now = Date.now()
): void {
  if (!surface) {
    return
  }
  pruneDisconnectedSurfaces()
  if (isWarmOrActive) {
    hiddenSurfaces.delete(surface)
    return
  }
  if (!hiddenSurfaces.has(surface)) {
    hiddenSurfaces.set(surface, now)
  }
}

export function forgetHiddenWorktreeSurface(surface: Element | null): void {
  if (surface) {
    hiddenSurfaces.delete(surface)
  }
}

export function canReleaseHiddenWorktreeWebglBacking(surface: Element, now = Date.now()): boolean {
  pruneDisconnectedSurfaces()
  const hiddenSinceMs = hiddenSurfaces.get(surface)
  if (hiddenSinceMs === undefined) {
    // Unknown surfaces (e.g. warmRendererWhileHidden / prewarm='warm') are never eligible for release.
    return false
  }
  if (now - hiddenSinceMs < COLD_HIDDEN_WORKTREE_RELEASE_DELAY_MS) {
    return false
  }
  // Map preserves insertion order; the tail entries are the most recently hidden terminal surfaces.
  let newerHiddenCount = 0
  let seenTarget = false
  for (const candidate of hiddenSurfaces.keys()) {
    if (candidate === surface) {
      seenTarget = true
      continue
    }
    if (seenTarget) {
      newerHiddenCount += 1
    }
  }
  return newerHiddenCount >= WARM_HIDDEN_WORKTREE_SURFACE_LIMIT
}
