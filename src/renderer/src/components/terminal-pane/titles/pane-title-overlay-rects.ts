import { smartPaneSplitSide } from '@/lib/pane-manager/pane-layout/smart-pane-split'

/** Preserve rect-state identity when measurements are unchanged to avoid React #185 render loops. */

// Tight enough to track subpixel border changes at fractional DPR while ignoring float noise.
const OVERLAY_RECT_EPSILON_PX = 0.01

export type PaneBorderInsets = {
  left: number
  right: number
  top: number
}

/** Place the header flush inside the pane's actual rendered border (subpixel at fractional DPR). */
export function computePaneTitleOverlayRect(
  paneRect: Pick<DOMRectReadOnly, 'left' | 'top' | 'width' | 'height'>,
  containerRect: Pick<DOMRectReadOnly, 'left' | 'top'>,
  borders: PaneBorderInsets
): PaneTitleOverlayRect {
  return {
    splitSide: smartPaneSplitSide(paneRect),
    left: paneRect.left - containerRect.left + borders.left,
    top: paneRect.top - containerRect.top + borders.top,
    width: Math.max(0, paneRect.width - borders.left - borders.right)
  }
}

export function arePaneTitleOverlayRectsEqual(
  a: Record<number, PaneTitleOverlayRect>,
  b: Record<number, PaneTitleOverlayRect>
): boolean {
  const aKeys = Object.keys(a)
  const bKeys = Object.keys(b)
  if (aKeys.length !== bKeys.length) {
    return false
  }
  return aKeys.every((key) => {
    const paneId = Number(key)
    const left = Math.abs((a[paneId]?.left ?? 0) - (b[paneId]?.left ?? 0))
    const top = Math.abs((a[paneId]?.top ?? 0) - (b[paneId]?.top ?? 0))
    const width = Math.abs((a[paneId]?.width ?? 0) - (b[paneId]?.width ?? 0))
    return (
      a[paneId]?.splitSide === b[paneId]?.splitSide &&
      left < OVERLAY_RECT_EPSILON_PX &&
      top < OVERLAY_RECT_EPSILON_PX &&
      width < OVERLAY_RECT_EPSILON_PX
    )
  })
}

/** Returns `prev` untouched when already empty — never a fresh {} literal. */
export function clearPaneTitleOverlayRects(
  prev: Record<number, PaneTitleOverlayRect>
): Record<number, PaneTitleOverlayRect> {
  return Object.keys(prev).length === 0 ? prev : {}
}

export type PaneTitleOverlayRect = {
  splitSide: 'right' | 'bottom'
  left: number
  top: number
  width: number
}
