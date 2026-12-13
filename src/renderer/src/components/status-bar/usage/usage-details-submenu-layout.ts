import { useLayoutEffect, useState, type RefObject } from 'react'

export const USAGE_DETAILS_MIN_WIDTH = 460
export const USAGE_DETAILS_RAIL_WIDTH = 52
export const USAGE_DETAILS_MIN_WIDTH_WITH_RAIL = USAGE_DETAILS_MIN_WIDTH + USAGE_DETAILS_RAIL_WIDTH
export const USAGE_DETAILS_EDGE_PADDING = 8

export type UsageDetailsSubmenuLayout = {
  sideOffset: number
  maxWidth: number
}

/**
 * Compute horizontal sideOffset and maxWidth so the Usage details submenu opens beside its
 * parent when there is room, and shifts over the parent (never clipping) on narrower windows.
 */
export function computeUsageDetailsSubmenuLayout(
  triggerRect: { left: number; right: number },
  viewportWidth: number,
  minWidth = USAGE_DETAILS_MIN_WIDTH,
  edgePadding = USAGE_DETAILS_EDGE_PADDING
): UsageDetailsSubmenuLayout {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) {
    return { sideOffset: 0, maxWidth: minWidth }
  }
  const usableViewport = Math.max(0, viewportWidth - 2 * edgePadding)
  const targetWidth = Math.min(minWidth, usableViewport)
  const spaceRight = Math.max(0, viewportWidth - edgePadding - triggerRect.right)
  const spaceLeft = Math.max(0, triggerRect.left - edgePadding)

  // Match Radix/Floating UI flip: open left only when right cannot fit and left has more room.
  const flipsLeft = spaceRight < targetWidth && spaceLeft > spaceRight
  const primarySpace = flipsLeft ? spaceLeft : spaceRight
  const oppositeOverlapLimit = flipsLeft
    ? Math.max(0, viewportWidth - edgePadding - triggerRect.left)
    : Math.max(0, triggerRect.right - edgePadding)

  const overflow = Math.max(0, targetWidth - primarySpace)
  const sideOffset = overflow > 0 ? -Math.min(overflow, oppositeOverlapLimit) : 0
  const maxWidth = Math.max(0, Math.min(usableViewport, primarySpace - sideOffset))
  return { sideOffset, maxWidth }
}

/** Measure trigger bounds on open and window resize so the submenu shifts instead of clipping. */
export function useUsageDetailsSubmenuLayout(
  open: boolean,
  triggerRef: RefObject<HTMLElement | null>,
  minWidth = USAGE_DETAILS_MIN_WIDTH
): UsageDetailsSubmenuLayout | null {
  const [layout, setLayout] = useState<UsageDetailsSubmenuLayout | null>(null)
  useLayoutEffect(() => {
    if (!open) {
      return
    }
    const update = (): void => {
      const rect = triggerRef.current?.getBoundingClientRect()
      if (!rect) {
        return
      }
      setLayout(computeUsageDetailsSubmenuLayout(rect, window.innerWidth, minWidth))
    }
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [minWidth, open, triggerRef])
  return open ? layout : null
}
