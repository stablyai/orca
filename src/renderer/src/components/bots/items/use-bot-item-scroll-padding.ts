import { useLayoutEffect, useRef, type RefObject } from 'react'
import { observeElementResize } from '@/lib/dom/shared-resize-observer'

/** Keyboard focus and scroll-into-view stop below an item's sticky header rather than under it; returns
 *  the header's ref. Measured when the header changes size or `content`, never on scroll. The scroller's
 *  owner calls it: a child's layout effect runs before the scroller's own ref is attached. */
export function useScrollPaddingBelow(
  scrollRef: RefObject<HTMLDivElement | null>,
  content: unknown
): RefObject<HTMLDivElement | null> {
  const header = useRef<HTMLDivElement | null>(null)
  // Layout effects, not passive: the Needs you scroll on open runs in a layout effect and reads this padding.
  useLayoutEffect(() => {
    const root = scrollRef.current
    const node = header.current
    if (!root || !node) {
      return
    }
    const previous = root.style.scrollPaddingTop
    const stopObserving = observeElementResize(node, () => measureScrollPaddingBelow(root, node))
    measureScrollPaddingBelow(root, node)
    return () => {
      stopObserving()
      root.style.scrollPaddingTop = previous
    }
  }, [scrollRef])
  // New content can change the header's height in the same commit as that scroll, before the observer reports it.
  useLayoutEffect(() => {
    const root = scrollRef.current
    const node = header.current
    if (root && node) {
      measureScrollPaddingBelow(root, node)
    }
  }, [scrollRef, content])
  return header
}

function measureScrollPaddingBelow(root: HTMLElement, node: HTMLElement): void {
  // offsetHeight is immune to ancestor transform animations (e.g. popover zoom-in-95).
  const padding = `${node.offsetHeight}px`
  if (root.style.scrollPaddingTop !== padding) {
    root.style.scrollPaddingTop = padding
  }
}
