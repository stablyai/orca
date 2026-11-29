import type { BrowserExtensionAnchorRect } from '../../../../shared/browser/extensions/browser-extension-toolbar-types'

type Rect = { x: number; y: number; width: number; height: number }
type Size = { width: number; height: number }

/** Chrome's action popup limits. */
export const BROWSER_EXTENSION_POPUP_MIN: Size = { width: 25, height: 25 }
export const BROWSER_EXTENSION_POPUP_MAX: Size = { width: 800, height: 600 }
/** Orca's menus open 4px off their trigger and keep 8px from the edges they would cross. */
const ANCHOR_GAP_PX = 4
const EDGE_INSET_PX = 8

export function clampBrowserExtensionPopupSize(size: Size): Size {
  const clamp = (value: number, min: number, max: number): number =>
    Math.round(Math.min(max, Math.max(min, Number.isFinite(value) ? value : min)))
  return {
    width: clamp(size.width, BROWSER_EXTENSION_POPUP_MIN.width, BROWSER_EXTENSION_POPUP_MAX.width),
    height: clamp(
      size.height,
      BROWSER_EXTENSION_POPUP_MIN.height,
      BROWSER_EXTENSION_POPUP_MAX.height
    )
  }
}

/** A renderer CSS-pixel rect in screen coordinates, given the window's content bounds and zoom. */
export function anchorToScreen(
  anchor: BrowserExtensionAnchorRect,
  contentBounds: Rect,
  zoomFactor: number
): Rect {
  return {
    x: Math.round(contentBounds.x + anchor.x * zoomFactor),
    y: Math.round(contentBounds.y + anchor.y * zoomFactor),
    width: Math.round(anchor.width * zoomFactor),
    height: Math.round(anchor.height * zoomFactor)
  }
}

export type BrowserExtensionPopupPlacement = {
  /** The anchor in screen pixels; its bottom is the toolbar's bottom edge. */
  anchor: Rect
  size: Size
  workArea: Rect
  /** Orca's window content bounds, which the popup stays inside when it fits. */
  windowBounds: Rect
  /** Orca's zoom, so the gap and inset match its menus at any zoom. */
  zoomFactor: number
}

/** Positions `size` inside [min, max]: at `preferred` when it fits, else at the nearer edge. */
function clampSpan(preferred: number, size: number, min: number, max: number): number {
  return Math.max(min, Math.min(preferred, max - size))
}

type Span = [min: number, max: number]

/** Clamps into the first span wide enough for `size`, else into `last`. */
function fitSpan(preferred: number, size: number, spans: Span[], last: Span): number {
  const [min, max] = spans.find(([lo, hi]) => hi - lo >= size) ?? last
  return clampSpan(preferred, size, min, max)
}

/**
 * Below the toolbar with its right edge on the button's (Chrome's toolbar bubble), an even inset
 * from Orca's window edges, or from the screen's when the window is too narrow; flips above the
 * button when there is no room below. Why not the window's bottom: the popup hangs from the
 * toolbar, so keeping it inside a short window would push it back over the toolbar; like a
 * browser's toolbar popup it may extend past the window, keeping the inset from the screen.
 */
export function placeBrowserExtensionPopup({
  anchor,
  size,
  workArea,
  windowBounds,
  zoomFactor
}: BrowserExtensionPopupPlacement): Rect {
  const gap = Math.round(ANCHOR_GAP_PX * zoomFactor)
  const inset = Math.round(EDGE_INSET_PX * zoomFactor)
  const workRight = workArea.x + workArea.width
  const workBottom = workArea.y + workArea.height
  const screenLeft = workArea.x + inset
  const screenRight = workRight - inset
  const x = fitSpan(
    anchor.x + anchor.width - size.width,
    size.width,
    [
      [
        Math.max(screenLeft, windowBounds.x + inset),
        Math.min(screenRight, windowBounds.x + windowBounds.width - inset)
      ],
      [screenLeft, screenRight]
    ],
    [workArea.x, workRight]
  )
  const below = anchor.y + anchor.height + gap
  const above = anchor.y - gap - size.height
  const preferredY =
    below + size.height <= workBottom - inset || above < workArea.y + inset ? below : above
  // Why clamp either choice: an anchor partly off the work area would put the popup's edge off it.
  const y = fitSpan(
    preferredY,
    size.height,
    [[workArea.y + inset, workBottom - inset]],
    [workArea.y, workBottom]
  )
  return { x, y, width: size.width, height: size.height }
}
