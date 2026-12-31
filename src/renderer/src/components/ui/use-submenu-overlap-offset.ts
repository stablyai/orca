import { useLayoutEffect, useState, type RefObject } from 'react'
import { autoUpdate } from '@floating-ui/dom'

const WINDOW_MARGIN = 8

/** Slides a submenu over its parent menu when neither side has room for `width`, since Radix only flips it. */
export function useSubmenuOverlapOffset({
  open,
  trigger,
  width,
  gap
}: {
  open: boolean
  trigger: RefObject<HTMLElement | null>
  width: number
  gap: number
}): number {
  const [sideOffset, setSideOffset] = useState(gap)
  useLayoutEffect(() => {
    if (!open) {
      return
    }
    const anchor = trigger.current
    if (!anchor) {
      return
    }
    const measure = () => {
      const rect = anchor.getBoundingClientRect()
      const viewport = document.documentElement.clientWidth
      const space = Math.max(rect.left - WINDOW_MARGIN, viewport - rect.right - WINDOW_MARGIN)
      setSideOffset(Math.min(gap, space - Math.min(width, viewport - 2 * WINDOW_MARGIN)))
    }
    const stop = autoUpdate(anchor, null, measure, { animationFrame: false })
    const observer = new ResizeObserver(measure)
    observer.observe(document.documentElement)
    return () => {
      stop()
      observer.disconnect()
    }
  }, [open, trigger, width, gap])
  return sideOffset
}
