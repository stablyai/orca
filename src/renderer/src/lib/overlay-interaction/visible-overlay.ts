// The always-mounted worktree sidebar is page chrome, not an Escape-owning popup.
const OVERLAY_SELECTOR =
  '[role="dialog"], [role="alertdialog"], [role="listbox"]:not([data-worktree-sidebar]):not([data-focus-behavior="page"]), [role="menu"]'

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

// Custom dialogs (e.g. DiffCommentPopover) carry no data-state and unmount when closed.
const OPEN_DIALOG_SELECTOR =
  '[role="dialog"]:not([data-state="closed"]), [role="alertdialog"]:not([data-state="closed"])'

/** An open dialog owns close chords even before focus moves into it, so the tab behind stays open. */
export function hasOpenDialog(): boolean {
  return document.querySelector(OPEN_DIALOG_SELECTOR) !== null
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
