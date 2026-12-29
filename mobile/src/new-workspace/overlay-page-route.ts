const OVERLAY_PAGE_ROUTE = /^\/h\/([^/?#]+)\/new-workspace$/

// Keep every layer above the overlay drawer transparent so its own scrim can dim the underlying screen.
export function isOverlayPageRoute(pathname: string): boolean {
  return OVERLAY_PAGE_ROUTE.test(pathname)
}

/** The computer a page asks the app's launcher for; null for any other route. */
export function overlayPageRouteHostId(href: string): string | null {
  const encoded = OVERLAY_PAGE_ROUTE.exec(href.split(/[?#]/)[0] ?? '')?.[1]
  try {
    return encoded ? decodeURIComponent(encoded) : null
  } catch {
    return null
  }
}
