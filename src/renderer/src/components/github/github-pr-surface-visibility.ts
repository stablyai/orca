/**
 * Tracks whether a merge surface is really on screen: a cell clipped by a scrolling list keeps a
 * window-sized rectangle, so the intersection observer's answer is required where it exists.
 */
export function observeSurfaceOnScreen(
  element: HTMLElement | null,
  onReveal: () => void
): { isVisible: () => boolean; disconnect: () => void } {
  const canObserve = !!element && typeof IntersectionObserver !== 'undefined'
  let intersecting = !canObserve
  const observer = canObserve
    ? new IntersectionObserver((entries) => {
        const last = entries.at(-1)
        if (!last) {
          return
        }
        intersecting = last.isIntersecting
        if (intersecting) {
          onReveal()
        }
      })
    : null
  if (element) {
    observer?.observe(element)
  }
  return {
    isVisible: () => intersecting && isOnScreen(element),
    disconnect: () => observer?.disconnect()
  }
}

function isOnScreen(element: HTMLElement | null): boolean {
  if (!element?.isConnected || document.visibilityState !== 'visible') {
    return false
  }
  if (typeof element.checkVisibility === 'function' && !element.checkVisibility()) {
    return false
  }
  const rect = element.getBoundingClientRect()
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    rect.bottom > 0 &&
    rect.right > 0 &&
    rect.top < window.innerHeight &&
    rect.left < window.innerWidth
  )
}
