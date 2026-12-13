// Track non-prewarmed hidden worktree surfaces so their WebGL drawing buffers release after
// HIDDEN_WEBGL_CANVAS_RELEASE_DELAY_MS (30s) while keeping the WebGL2 context and glyph atlas warm.
// Active, hover-prewarmed, and keyboard-neighbor-prewarmed surfaces stay excluded for 0ms switches;
// released canvases restore synchronously inside ResizeObserver before first paint (~0.1-0.2ms).
const releasableHiddenSurfaces = new WeakSet<Element>()
const releasableListeners = new WeakMap<Element, Set<() => void>>()

export function noteWorktreeSurfaceVisibility(
  surface: Element | null,
  isWarmOrActive: boolean
): void {
  if (!surface) {
    return
  }
  if (isWarmOrActive) {
    releasableHiddenSurfaces.delete(surface)
    // An active worktree can still have a hidden tab with no resize on activation.
    if (surface.hasAttribute('data-worktree-surface-hidden')) {
      return
    }
  } else {
    releasableHiddenSurfaces.add(surface)
  }
  const listeners = releasableListeners.get(surface)
  if (listeners) {
    for (const listener of Array.from(listeners)) {
      listener()
    }
  }
}

export function forgetHiddenWorktreeSurface(surface: Element | null): void {
  if (surface) {
    releasableHiddenSurfaces.delete(surface)
    releasableListeners.delete(surface)
  }
}

export function canReleaseHiddenWorktreeWebglBacking(surface: Element): boolean {
  // Unknown surfaces (e.g. before first effect or warmRendererWhileHidden) stay protected.
  return releasableHiddenSurfaces.has(surface)
}

/** Notify once when a protected hidden surface transitions to releasable so callers avoid 30s polling loops. */
export function subscribeHiddenWorktreeSurfaceReleasable(
  surface: Element,
  listener: () => void
): () => void {
  let listeners = releasableListeners.get(surface)
  if (!listeners) {
    listeners = new Set()
    releasableListeners.set(surface, listeners)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      releasableListeners.delete(surface)
    }
  }
}
