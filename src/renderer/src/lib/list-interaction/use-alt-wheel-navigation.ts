import { useEffect, type RefObject } from 'react'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { useLatestHandler } from '@/lib/use-latest-handler'

const WHEEL_BURST_GAP_MS = 160

export function useAltWheelNavigation(
  root: RefObject<HTMLElement | null>,
  navigate: (direction: -1 | 1) => void,
  options: { ancestor?: string; enabled?: boolean } = {}
): void {
  const { ancestor, enabled = true } = options
  const step = useLatestHandler(navigate)
  useEffect(() => {
    const node = ancestor ? root.current?.closest<HTMLElement>(ancestor) : root.current
    if (!node || !enabled) {
      return
    }
    let lastPixelWheelAt = -Infinity
    const onWheel = (event: WheelEvent): void => {
      if (!event.altKey) {
        lastPixelWheelAt = -Infinity
        return
      }
      const deltaMode = event.deltaMode
      if (
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        Math.abs(event.deltaY) <= Math.abs(event.deltaX) ||
        !root.current?.checkVisibility() ||
        hasVisibleOverlay()
      ) {
        return
      }
      // Keep the tail of a trackpad gesture from stepping again or scrolling the pane.
      event.preventDefault()
      event.stopPropagation()
      if (deltaMode === WheelEvent.DOM_DELTA_PIXEL) {
        const gap = event.timeStamp - lastPixelWheelAt
        lastPixelWheelAt = event.timeStamp
        if (gap < WHEEL_BURST_GAP_MS) {
          return
        }
      }
      step(event.deltaY < 0 ? -1 : 1)
    }
    node.addEventListener('wheel', onWheel, { passive: false })
    return () => node.removeEventListener('wheel', onWheel)
  }, [ancestor, enabled, root, step])
}
