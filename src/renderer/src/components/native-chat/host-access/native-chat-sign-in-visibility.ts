import {
  collectClippingAncestors,
  isElementFullyContained
} from './native-chat-sign-in-clip-geometry'

export type NativeChatSignInOwner = 'dock' | 'transcript'

export type NativeChatSignInVisibilitySnapshot = {
  owner: NativeChatSignInOwner
  ownerKey: string | null
}

const USER_SCROLL_INTENT_WINDOW_MS = 500
const POST_ENTER_REBOUND_FRAMES = 4
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '])

type RegisteredCandidate = {
  element: Element
  clipAncestors: Element[]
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
 *   scroller and every cached clipping ancestor.
 * - If a `dock -> transcript` transition rebounds to `dock` within the bounded post-enter window
 *   (e.g. delayed `NativeChatDockFit` fold or wrap height change), settles on `dock` until an
 *   EXTERNAL invalidation occurs: user-initiated scroll (wheel/touch/pointer/scroll-key), root pane
 *   resize, or candidate set/identity change — never cleared by programmatic/layout scroll clamping.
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

  // Bounded post-enter rebound window catches delayed NativeChatDockFit / wrap layout rebounds.
  let postEnterFramesRemaining = 0
  let settledOnDock = false
  let lastUserScrollIntentAt = Number.NEGATIVE_INFINITY

  const publish = (next: NativeChatSignInVisibilitySnapshot): void => {
    if (snapshot.owner === next.owner && snapshot.ownerKey === next.ownerKey) {
      return
    }
    const enteringTranscript = snapshot.owner === 'dock' && next.owner === 'transcript'
    const reboundingToDock =
      postEnterFramesRemaining > 0 && snapshot.owner === 'transcript' && next.owner === 'dock'
    snapshot = next
    if (reboundingToDock) {
      postEnterFramesRemaining = 0
      settledOnDock = true
    } else if (enteringTranscript) {
      postEnterFramesRemaining = POST_ENTER_REBOUND_FRAMES
      scheduleMeasure()
    } else {
      postEnterFramesRemaining = 0
    }
    for (const notify of listeners) {
      notify()
    }
  }

  const clearExternalSettle = (): void => {
    settledOnDock = false
    postEnterFramesRemaining = 0
  }

  const measureNow = (): void => {
    rafId = null
    if (!paneVisible || candidates.size === 0) {
      postEnterFramesRemaining = 0
      publish({ owner: 'dock', ownerKey: null })
      return
    }
    // Check candidates newest-first using cached clipAncestors so scroll frames avoid getComputedStyle churn.
    const entries = Array.from(candidates.entries()).toReversed()
    let visibleKey: string | null = null
    for (const [key, entry] of entries) {
      if (isElementFullyContained(entry.element, entry.clipAncestors)) {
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
    if (postEnterFramesRemaining > 0 && snapshot.owner === 'transcript') {
      postEnterFramesRemaining -= 1
      if (postEnterFramesRemaining > 0) {
        scheduleMeasure()
      }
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

  const bindCandidate = (element: Element): RegisteredCandidate => {
    const { clipAncestors, scrollAncestors } = collectClippingAncestors(element, rootElement)
    const disposers: (() => void)[] = []

    const markUserScrollIntent = (): void => {
      lastUserScrollIntentAt = Date.now()
    }
    const onKeyDown = (event: Event): void => {
      if (event instanceof KeyboardEvent && SCROLL_KEYS.has(event.key)) {
        markUserScrollIntent()
      }
    }
    const onScroll = (): void => {
      // Only clear the settle latch when scroll follows genuine user input (never programmatic bottom-anchoring).
      if (Date.now() - lastUserScrollIntentAt <= USER_SCROLL_INTENT_WINDOW_MS) {
        clearExternalSettle()
      }
      scheduleMeasure()
    }
    for (const scroller of scrollAncestors) {
      scroller.addEventListener('wheel', markUserScrollIntent, { passive: true })
      scroller.addEventListener('touchstart', markUserScrollIntent, { passive: true })
      scroller.addEventListener('pointerdown', markUserScrollIntent, { passive: true })
      scroller.addEventListener('keydown', onKeyDown, { passive: true })
      scroller.addEventListener('scroll', onScroll, { passive: true })
      disposers.push(() => {
        scroller.removeEventListener('wheel', markUserScrollIntent)
        scroller.removeEventListener('touchstart', markUserScrollIntent)
        scroller.removeEventListener('pointerdown', markUserScrollIntent)
        scroller.removeEventListener('keydown', onKeyDown)
        scroller.removeEventListener('scroll', onScroll)
      })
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
    return { element, clipAncestors, cleanup }
  }

  const rebindAllCandidates = (): void => {
    for (const [key, existing] of Array.from(candidates.entries())) {
      existing.cleanup()
      candidates.set(key, bindCandidate(existing.element))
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
    // Rebind candidates registered before root was attached so clipAncestors stop at root (F3).
    if (candidates.size > 0) {
      rebindAllCandidates()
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
    candidates.set(key, bindCandidate(element))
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
    postEnterFramesRemaining = 0
    lastUserScrollIntentAt = Number.NEGATIVE_INFINITY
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
