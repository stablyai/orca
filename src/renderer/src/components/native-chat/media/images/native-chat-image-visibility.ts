type VisibilityListener = (isVisible: boolean) => void

type ObservedEntry = {
  listener: VisibilityListener
  lastVisible: boolean | undefined
}

type ResizeTargetState = {
  elements: Set<Element>
  nonEmpty: boolean
}

type BoxRect = Pick<DOMRect, 'top' | 'left' | 'right' | 'bottom' | 'width' | 'height'>

type AncestorClipInfo = {
  clipX: boolean
  clipY: boolean
  rect: BoxRect
}

type RootObserver = {
  root: Element | null
  observer: IntersectionObserver
  resizeObserver: ResizeObserver | null
  resizeTargets: Map<Element, ResizeTargetState>
  entries: Map<Element, ObservedEntry>
  pendingElements: Set<Element>
  syncFrame: number | null
}

const VISIBILITY_MARGIN_PX = 128
const TRANSCRIPT_SCROLL_SELECTOR = '[data-native-chat-scroll]'
const RETAINED_PANE_HOST_SELECTOR = '[data-retained-pane-host]'
const CLIP_OVERFLOW_VALUES = new Set(['hidden', 'clip', 'auto', 'scroll'])
const EMPTY_RECT: BoxRect = { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }

const rootObservers = new Map<Element | null, RootObserver>()

function notifyEntry(entry: ObservedEntry, isVisible: boolean): void {
  if (entry.lastVisible === isVisible) {
    return
  }
  entry.lastVisible = isVisible
  entry.listener(isVisible)
}

/** Intersect `rect` through every clipping ancestor up to `root`, matching IO threshold-0 touching edges. */
function visibleRectInRoot(
  element: Element,
  rect: BoxRect,
  root: Element | null,
  cache: Map<Element, AncestorClipInfo>
): { top: number; left: number; right: number; bottom: number } | null {
  let top = rect.top
  let left = rect.left
  let right = rect.right
  let bottom = rect.bottom
  let ancestor = element.parentElement
  while (ancestor && ancestor !== root) {
    let info = cache.get(ancestor)
    if (!info) {
      const style = getComputedStyle(ancestor)
      const clipX = CLIP_OVERFLOW_VALUES.has(style.overflowX)
      const clipY = CLIP_OVERFLOW_VALUES.has(style.overflowY)
      info = {
        clipX,
        clipY,
        rect: clipX || clipY ? ancestor.getBoundingClientRect() : EMPTY_RECT
      }
      cache.set(ancestor, info)
    }
    if (info.clipY) {
      if (info.rect.height <= 0) {
        return null
      }
      top = Math.max(top, info.rect.top)
      bottom = Math.min(bottom, info.rect.bottom)
      if (top > bottom) {
        return null
      }
    }
    if (info.clipX) {
      if (info.rect.width <= 0) {
        return null
      }
      left = Math.max(left, info.rect.left)
      right = Math.min(right, info.rect.right)
      if (left > right) {
        return null
      }
    }
    ancestor = ancestor.parentElement
  }
  return { top, left, right, bottom }
}

function syncGroupVisibility(group: RootObserver): void {
  group.syncFrame = null
  if (group.pendingElements.size === 0) {
    return
  }
  const targets = Array.from(group.pendingElements)
  group.pendingElements.clear()
  const rootRect: BoxRect = group.root
    ? group.root.getBoundingClientRect()
    : {
        top: 0,
        left: 0,
        right: window.innerWidth,
        bottom: window.innerHeight,
        width: window.innerWidth,
        height: window.innerHeight
      }
  if (rootRect.width <= 0 || rootRect.height <= 0) {
    return
  }
  // Batch every layout read before notifying listeners so mounting a row of tiles cannot thrash layout.
  const ancestorCache = new Map<Element, AncestorClipInfo>()
  const updates: [ObservedEntry, boolean][] = []
  for (const element of targets) {
    const entry = group.entries.get(element)
    if (!entry || !element.isConnected) {
      continue
    }
    const rect = element.getBoundingClientRect()
    if (rect.width <= 0 && rect.height <= 0) {
      continue
    }
    const withinRoot = (box: { top: number; left: number; right: number; bottom: number }) =>
      box.bottom >= rootRect.top - VISIBILITY_MARGIN_PX &&
      box.top <= rootRect.bottom + VISIBILITY_MARGIN_PX &&
      box.right >= rootRect.left - VISIBILITY_MARGIN_PX &&
      box.left <= rootRect.right + VISIBILITY_MARGIN_PX
    // Skip ancestor style/layout reads for tiles already outside the root margin (clipping only shrinks rects).
    const clipped = withinRoot(rect)
      ? visibleRectInRoot(element, rect, group.root, ancestorCache)
      : null
    const near = clipped !== null && withinRoot(clipped)
    updates.push([entry, near])
  }
  for (const [entry, near] of updates) {
    notifyEntry(entry, near)
  }
}

function scheduleGroupSync(group: RootObserver): void {
  if (group.syncFrame !== null || typeof requestAnimationFrame !== 'function') {
    return
  }
  group.syncFrame = requestAnimationFrame(() => syncGroupVisibility(group))
}

function getOrCreateRootObserver(root: Element | null): RootObserver {
  const existing = rootObservers.get(root)
  if (existing) {
    return existing
  }
  const entries = new Map<Element, ObservedEntry>()
  const resizeTargets = new Map<Element, ResizeTargetState>()
  const pendingElements = new Set<Element>()
  const observer = new IntersectionObserver(
    (observedEntries) => {
      for (const item of observedEntries) {
        pendingElements.delete(item.target)
        const entry = entries.get(item.target)
        if (entry) {
          notifyEntry(entry, item.isIntersecting)
        }
      }
    },
    { root, rootMargin: `${VISIBILITY_MARGIN_PX}px` }
  )
  const group: RootObserver = {
    root,
    observer,
    resizeObserver: null,
    resizeTargets,
    entries,
    pendingElements,
    syncFrame: null
  }
  // Chromium can drop IntersectionObserver updates across RetainedPaneHost anchor/display swaps.
  if (typeof ResizeObserver === 'function') {
    group.resizeObserver = new ResizeObserver((resized) => {
      let needsSync = false
      for (const item of resized) {
        const state = resizeTargets.get(item.target)
        if (!state) {
          continue
        }
        const nonEmpty = item.contentRect.width > 0 && item.contentRect.height > 0
        const recovered = !state.nonEmpty && nonEmpty
        state.nonEmpty = nonEmpty
        if (!recovered) {
          continue
        }
        // Only recover targets when a hidden/unanchored pane regains a box; ordinary resizes stay on IO.
        for (const target of state.elements) {
          observer.unobserve(target)
          observer.observe(target)
          pendingElements.add(target)
        }
        needsSync = true
      }
      if (needsSync) {
        scheduleGroupSync(group)
      }
    })
  }
  rootObservers.set(root, group)
  return group
}

export function observeTranscriptVisibility(
  element: Element,
  listener: VisibilityListener
): () => void {
  if (typeof IntersectionObserver === 'undefined') {
    listener(true)
    return () => {}
  }

  const root = element.closest(TRANSCRIPT_SCROLL_SELECTOR)
  const group = getOrCreateRootObserver(root)
  const resizeTarget = root ?? element.closest(RETAINED_PANE_HOST_SELECTOR)
  if (resizeTarget && group.resizeObserver) {
    let state = group.resizeTargets.get(resizeTarget)
    if (!state) {
      const rect = resizeTarget.getBoundingClientRect()
      state = {
        elements: new Set(),
        nonEmpty: rect.width > 0 && rect.height > 0
      }
      group.resizeTargets.set(resizeTarget, state)
      group.resizeObserver.observe(resizeTarget)
    }
    state.elements.add(element)
  }

  group.entries.set(element, { listener, lastVisible: undefined })
  group.pendingElements.add(element)
  group.observer.observe(element)
  scheduleGroupSync(group)

  return () => {
    group.entries.delete(element)
    group.pendingElements.delete(element)
    group.observer.unobserve(element)
    if (resizeTarget && group.resizeObserver) {
      const state = group.resizeTargets.get(resizeTarget)
      if (state) {
        state.elements.delete(element)
        if (state.elements.size === 0) {
          group.resizeTargets.delete(resizeTarget)
          group.resizeObserver.unobserve(resizeTarget)
        }
      }
    }
    if (group.entries.size === 0) {
      if (group.syncFrame !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(group.syncFrame)
        group.syncFrame = null
      }
      group.observer.disconnect()
      group.resizeObserver?.disconnect()
      rootObservers.delete(root)
    }
  }
}
