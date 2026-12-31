import { OPEN_MODAL_OVERLAY_SELECTOR } from './body-overlay-attributes'

// The always-mounted worktree sidebar is page chrome, not an Escape-owning popup.
const OVERLAY_SELECTOR =
  '[role="dialog"], [role="alertdialog"], [role="listbox"]:not([data-worktree-sidebar]):not([data-focus-behavior="page"]), [role="menu"]'

const OPEN_DIALOG_SELECTOR =
  '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]'

/** Dialogs portal to the end of the body as they open, so the last shown one is drawn on top. */
export function getFrontOpenDialog(): HTMLElement | undefined {
  // Why: read body layers from the end; with a dialog open, the large app root is never scanned.
  for (const layer of Array.from(document.body.children).toReversed()) {
    const dialogs = Array.from(layer.querySelectorAll<HTMLElement>(OPEN_DIALOG_SELECTOR))
    if (layer instanceof HTMLElement && layer.matches(OPEN_DIALOG_SELECTOR)) {
      dialogs.unshift(layer)
    }
    // Why: a pane's portal container joins the body when the pane mounts, so a dialog left open
    // in a hidden pane can sit after the shown one.
    const front = dialogs.findLast((dialog) => dialog.checkVisibility())
    if (front) {
      return front
    }
  }
  return undefined
}

type VisibleOverlayOptions = {
  /** Capture source scopes even when a nested modal hides them from accessibility. */
  includeAriaHidden?: boolean
  /** Overlays inside a match are treated as page content, not as a layer above it. */
  ignoreSelector?: string
  /** Ignore matching chrome itself while retaining overlays nested within it. */
  ignoreMatches?: string
  /** Layers containing these owners are part of their surface, rather than above it. */
  ignoreContaining?: Element | readonly Element[]
  /** An overlay animating out no longer outranks focus that was queued before it closed. */
  ignoreDismissed?: boolean
}

/** Live overlays own Escape before page handlers and outrank queued terminal focus. */
export function hasVisibleOverlay(options?: VisibleOverlayOptions): boolean {
  return Array.from(document.querySelectorAll(OVERLAY_SELECTOR)).some((element) =>
    isVisibleOverlay(element, options)
  )
}

export function getVisibleOverlays(options?: VisibleOverlayOptions): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(OVERLAY_SELECTOR)).filter((element) =>
    isVisibleOverlay(element, options)
  )
}

export function isVisibleOverlay(element: Element, options?: VisibleOverlayOptions): boolean {
  if (!(element instanceof HTMLElement)) {
    return false
  }
  if (!options?.includeAriaHidden && element.closest('[aria-hidden="true"]')) {
    return false
  }
  if (options?.ignoreSelector && element.closest(options.ignoreSelector)) {
    return false
  }
  if (options?.ignoreMatches && element.matches(options.ignoreMatches)) {
    return false
  }
  const owners = options?.ignoreContaining
  if (
    owners instanceof Element
      ? element.contains(owners)
      : owners?.some((owner) => element.contains(owner))
  ) {
    return false
  }
  // Dismissed overlays remain painted during ~300ms exit animation; exclude them from focus ownership. Escape checks run before closed attributes update and must opt out.
  if (options?.ignoreDismissed && element.getAttribute('data-state') === 'closed') {
    return false
  }
  const style = window.getComputedStyle(element)
  return (
    style.display !== 'none' && style.visibility !== 'hidden' && element.getClientRects().length > 0
  )
}

// The z-50 layer Dialog and Sheet use unless a caller raises them.
const DEFAULT_MODAL_Z_INDEX = 50

/** A modal covers the window, so workspace commands would act on tabs hidden behind it. Backdrops
 *  portal to body or to a pane's container on it (native chat); one in a hidden pane does not count. */
export function isModalBackdropShown(): boolean {
  return hasShownModalBackdrop(() => true)
}

/** A default-layer dialog opened now would sit, focused, behind this modal's backdrop. */
export function isModalShownAboveDefaultLayer(): boolean {
  return hasShownModalBackdrop(
    (backdrop) => Number(getComputedStyle(backdrop).zIndex) > DEFAULT_MODAL_Z_INDEX
  )
}

/** Search's own backdrop still reads as open in the tick that runs the picked command. */
export function isModalShownBehindPalette(): boolean {
  return hasShownModalBackdrop(
    (backdrop) => backdrop.getAttribute('data-command-dialog-surface') !== 'palette'
  )
}

function hasShownModalBackdrop(matches: (backdrop: Element) => boolean): boolean {
  // Why: read only body-level layers; a document-wide selector scan costs ms on a large DOM.
  for (const layer of document.body.children) {
    const backdrops = layer.hasAttribute('data-activity-portal-container')
      ? layer.children
      : [layer]
    for (const backdrop of backdrops) {
      if (
        backdrop.matches(OPEN_MODAL_OVERLAY_SELECTOR) &&
        backdrop.checkVisibility() &&
        matches(backdrop)
      ) {
        return true
      }
    }
  }
  return false
}

// These don't own Escape, but still paint above pages: popper surfaces (tooltips, hover cards),
// toasts, modal backdrops, the floating workspace and opted-in page notes.
export const OVERLAY_LAYER_SELECTOR = `${OVERLAY_SELECTOR}, [data-radix-popper-content-wrapper], [data-sonner-toast], [data-slot$="-overlay"], [data-floating-terminal-panel], [data-paints-over-native-views]`

/** Whether any overlay paints over `owner`'s `rect`; a native view there would hide it. Layers
 *  holding `owner`, like a floating workspace showing the page, are under it, not over it. */
export function hasVisibleOverlayOver(rect: DOMRectReadOnly, owner: Element): boolean {
  return Array.from(document.querySelectorAll(OVERLAY_LAYER_SELECTOR)).some((element) => {
    // Painted, not accessible: a modal's hideOthers() marks its own backdrop aria-hidden.
    if (
      element.contains(owner) ||
      !element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    ) {
      return false
    }
    const box = element.getBoundingClientRect()
    return (
      box.width > 0 &&
      box.height > 0 &&
      box.left < rect.right &&
      box.right > rect.left &&
      box.top < rect.bottom &&
      box.bottom > rect.top
    )
  })
}
