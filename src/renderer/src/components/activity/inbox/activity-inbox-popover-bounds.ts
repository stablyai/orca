// Bounds for the Activity item popover: it fills the window from just below the title bar to the bottom.
// Radix turns the collision padding into --radix-popover-content-available-height, which the popover
// uses as its height, so a short window shrinks it instead of pushing it off screen or over the title bar.

export const ACTIVITY_POPOVER_MARGIN = 12

type CollisionPadding = { top: number; right: number; bottom: number; left: number }

/** Reads the title bar height from the app layout the anchor sits in (tiling mode overrides it there). */
export function readAppHeaderHeight(element: Element | null): number {
  const source = element ?? document.documentElement
  const height = Number.parseFloat(getComputedStyle(source).getPropertyValue('--app-header-height'))
  return Number.isFinite(height) && height > 0 ? height : 0
}

export function activityPopoverCollisionPadding(headerHeight: number): CollisionPadding {
  return {
    top: Math.max(0, headerHeight) + ACTIVITY_POPOVER_MARGIN,
    right: ACTIVITY_POPOVER_MARGIN,
    bottom: ACTIVITY_POPOVER_MARGIN,
    left: ACTIVITY_POPOVER_MARGIN
  }
}
