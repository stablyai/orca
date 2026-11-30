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

export function collectClippingAncestors(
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

/** Plain `fullyContained` (`EPS = 1px`) against the viewport and every clipping ancestor's inner client box. */
export function isElementFullyContained(
  element: Element,
  clipAncestors: readonly Element[]
): boolean {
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
