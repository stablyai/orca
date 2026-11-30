export type NativeChatSignInOwner = 'dock' | 'transcript'

export type NativeChatSignInVisibilitySnapshot = {
  owner: NativeChatSignInOwner
  ownerKey: string | null
}

type ClipRect = { left: number; top: number; right: number; bottom: number }

const CONTAINMENT_EPS_PX = 1

function isClippingOverflow(value: string): boolean {
  return value === 'auto' || value === 'scroll' || value === 'hidden' || value === 'clip'
}

function isScrollableOverflow(value: string): boolean {
  return value === 'auto' || value === 'scroll'
}

function intersectClipRect(a: ClipRect, b: ClipRect): ClipRect {
  return {
    left: Math.max(a.left, b.left),
    top: Math.max(a.top, b.top),
    right: Math.min(a.right, b.right),
    bottom: Math.min(a.bottom, b.bottom)
  }
}

function innerClientRect(element: Element): ClipRect {
  const rect = element.getBoundingClientRect()
  const left = rect.left + element.clientLeft
  const top = rect.top + element.clientTop
  return {
    left,
    top,
    right: left + element.clientWidth,
    bottom: top + element.clientHeight
  }
}

function collectClippingAncestors(
  element: Element,
  stopAt: Element | null
): { clipAncestors: Element[]; scrollAncestors: Element[] } {
  const clipAncestors: Element[] = []
  const scrollAncestors: Element[] = []
  let current = element.parentElement
  while (current) {
    const style = getComputedStyle(current)
    const clipsX = isClippingOverflow(style.overflowX)
    const clipsY = isClippingOverflow(style.overflowY)
    if (clipsX || clipsY) {
      clipAncestors.push(current)
    }
    if (isScrollableOverflow(style.overflowX) || isScrollableOverflow(style.overflowY)) {
      scrollAncestors.push(current)
    }
    if (current === stopAt) {
      break
    }
    current = current.parentElement
  }
  return { clipAncestors, scrollAncestors }
}

function isElementFullyContained(element: Element, clipAncestors: readonly Element[]): boolean {
  if (!element.isConnected) {
    return false
  }
  const rect = element.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) {
    return false
  }
  let clip: ClipRect = {
    left: 0,
    top: 0,
    right: window.innerWidth,
    bottom: window.innerHeight
  }
  for (const ancestor of clipAncestors) {
    if (!ancestor.isConnected) {
      return false
    }
    clip = intersectClipRect(clip, innerClientRect(ancestor))
    if (clip.right <= clip.left || clip.bottom <= clip.top) {
      return false
    }
  }
  return (
    rect.left >= clip.left - CONTAINMENT_EPS_PX &&
    rect.right <= clip.right + CONTAINMENT_EPS_PX &&
    rect.top >= clip.top - CONTAINMENT_EPS_PX &&
    rect.bottom <= clip.bottom + CONTAINMENT_EPS_PX
  )
}

type RegisteredCandidate = {
  element: Element
  cleanup: () => void
}

export type NativeChatSignInVisibilityStore = {
  subscribe: (listener: () => void) => () => void
  read: () => NativeChatSignInVisibilitySnapshot
  setVisible: (visible: boolean) => void
  setRootElement: (root: Element | null) => void
  observeTranscriptRow: (key: string, element: Element) => () => void
  dispose: () => void
}

/**
 * Atomic two-surface ownership store (`dock` vs `transcript`) for PR 3a sign-in recovery.
 * - Conservative fallback to `dock` when hidden, unmeasured, detached, zero-size, or clipped.
 * - Plain `fullyContained` (`EPS = 1px`) against the intersected inner client box of the transcript
 *   scroller and every clipping ancestor.
 * - If a `dock -> transcript` transition immediately rebounds to `dock` on post-commit layout
 *   (e.g. `NativeChatDockFit` dropping a level or 300px wrap height change), settles on `dock`
 *   until an EXTERNAL invalidation occurs (user scroll on transcript scroller, root pane resize,
 *   or candidate set/identity change) — never cleared by the dock card's own mount/unmount.
 */
export function createNativeChatSignInVisibility(): NativeChatSignInVisibilityStore {
  const candidates = new Map<string, RegisteredCandidate>()
  const listeners = new Set<() => void>()
  let paneVisible = true
  let rootElement: Element | null = null
  let rootResizeObserver: ResizeObserver | null = null
  let lastRootSize: { width: number; height: number } | null = null
  let snapshot: NativeChatSignInVisibilitySnapshot = { owner: 'dock', ownerKey: null }
  let rafId: number | null = null

  // Tracks an immediate post-commit rebound after `dock -> transcript` so the pane cannot bounce.
  let pendingPostEnterCheck = false
  let settledOnDock = false

  const publish = (next: NativeChatSignInVisibilitySnapshot): void => {
    if (snapshot.owner === next.owner && snapshot.ownerKey === next.ownerKey) {
      return
    }
    const enteringTranscript = snapshot.owner === 'dock' && next.owner === 'transcript'
    const reboundingToDock =
      pendingPostEnterCheck && snapshot.owner === 'transcript' && next.owner === 'dock'
    snapshot = next
    if (reboundingToDock) {
      pendingPostEnterCheck = false
      settledOnDock = true
    } else if (enteringTranscript) {
      pendingPostEnterCheck = true
      scheduleMeasure()
    } else {
      pendingPostEnterCheck = false
    }
    for (const notify of listeners) {
      notify()
    }
  }

  const clearExternalSettle = (): void => {
    settledOnDock = false
    pendingPostEnterCheck = false
  }

  const measureNow = (): void => {
    rafId = null
    if (!paneVisible || candidates.size === 0) {
      pendingPostEnterCheck = false
      publish({ owner: 'dock', ownerKey: null })
      return
    }
    // Check candidates newest-first so the latest visible sign-in row wins cleanly.
    const entries = Array.from(candidates.entries()).toReversed()
    let visibleKey: string | null = null
    for (const [key, entry] of entries) {
      const { clipAncestors } = collectClippingAncestors(entry.element, rootElement)
      if (isElementFullyContained(entry.element, clipAncestors)) {
        visibleKey = key
        break
      }
    }
    if (visibleKey === null) {
      publish({ owner: 'dock', ownerKey: null })
      return
    }
    if (settledOnDock && snapshot.owner === 'dock') {
      return
    }
    if (pendingPostEnterCheck && snapshot.owner === 'transcript') {
      pendingPostEnterCheck = false
    }
    publish({ owner: 'transcript', ownerKey: visibleKey })
  }

  const scheduleMeasure = (): void => {
    if (rafId !== null) {
      return
    }
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(measureNow)
    } else {
      measureNow()
    }
  }

  const detachRootObserver = (): void => {
    rootResizeObserver?.disconnect()
    rootResizeObserver = null
    lastRootSize = null
  }

  const setRootElement = (root: Element | null): void => {
    if (rootElement === root) {
      return
    }
    detachRootObserver()
    rootElement = root
    if (root && typeof ResizeObserver === 'function') {
      const initial = root.getBoundingClientRect()
      lastRootSize = { width: Math.round(initial.width), height: Math.round(initial.height) }
      rootResizeObserver = new ResizeObserver(() => {
        const rect = root.getBoundingClientRect()
        const width = Math.round(rect.width)
        const height = Math.round(rect.height)
        if (!lastRootSize || lastRootSize.width !== width || lastRootSize.height !== height) {
          lastRootSize = { width, height }
          clearExternalSettle()
          scheduleMeasure()
        }
      })
      rootResizeObserver.observe(root)
    }
    clearExternalSettle()
    scheduleMeasure()
  }

  const setVisible = (visible: boolean): void => {
    if (paneVisible === visible) {
      return
    }
    paneVisible = visible
    if (!visible) {
      publish({ owner: 'dock', ownerKey: null })
      return
    }
    clearExternalSettle()
    scheduleMeasure()
  }

  const observeTranscriptRow = (key: string, element: Element): (() => void) => {
    candidates.get(key)?.cleanup()
    const { clipAncestors, scrollAncestors } = collectClippingAncestors(element, rootElement)
    const disposers: (() => void)[] = []

    const onUserScroll = (): void => {
      clearExternalSettle()
      scheduleMeasure()
    }
    for (const scroller of scrollAncestors) {
      scroller.addEventListener('scroll', onUserScroll, { passive: true })
      disposers.push(() => scroller.removeEventListener('scroll', onUserScroll))
    }

    if (typeof ResizeObserver === 'function') {
      const resizeObserver = new ResizeObserver(() => {
        scheduleMeasure()
      })
      resizeObserver.observe(element)
      for (const ancestor of clipAncestors) {
        resizeObserver.observe(ancestor)
      }
      disposers.push(() => resizeObserver.disconnect())
    }

    if (typeof IntersectionObserver === 'function') {
      const intersectionObserver = new IntersectionObserver(
        () => {
          scheduleMeasure()
        },
        { root: scrollAncestors[0] ?? null, threshold: [0, 0.5, 1] }
      )
      intersectionObserver.observe(element)
      disposers.push(() => intersectionObserver.disconnect())
    }

    const cleanup = (): void => {
      for (const dispose of disposers) {
        dispose()
      }
    }
    candidates.set(key, { element, cleanup })
    clearExternalSettle()
    scheduleMeasure()

    return () => {
      const existing = candidates.get(key)
      if (existing?.element === element) {
        existing.cleanup()
        candidates.delete(key)
        clearExternalSettle()
        // Immediately fall back to dock if the removed element was the current inline owner.
        if (snapshot.owner === 'transcript' && snapshot.ownerKey === key) {
          publish({ owner: 'dock', ownerKey: null })
        }
        scheduleMeasure()
      }
    }
  }

  const dispose = (): void => {
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId)
      rafId = null
    }
    detachRootObserver()
    for (const entry of candidates.values()) {
      entry.cleanup()
    }
    candidates.clear()
    listeners.clear()
    settledOnDock = false
    pendingPostEnterCheck = false
    snapshot = { owner: 'dock', ownerKey: null }
  }

  return {
    subscribe: (notify) => {
      listeners.add(notify)
      return () => {
        listeners.delete(notify)
      }
    },
    read: () => snapshot,
    setVisible,
    setRootElement,
    observeTranscriptRow,
    dispose
  }
}
