/** Where a drawer that opens beside the workspace list starts: right of the app rail and, when open, the list. */
export function resolveSidebarDrawerLeftEdge({
  sidebarOpen,
  sidebarWidth,
  railWidth
}: {
  sidebarOpen: boolean
  sidebarWidth: number
  railWidth: number
}): { left: number; leftCss: string } {
  const listLeftCss = `calc(var(--workspace-sidebar-live-width, ${sidebarWidth}px) * var(--sidebar-zoom-ratio, 1))`
  if (!sidebarOpen) {
    return { left: railWidth, leftCss: `${railWidth}px` }
  }
  return {
    left: railWidth + sidebarWidth,
    leftCss: railWidth > 0 ? `calc(${railWidth}px + ${listLeftCss})` : listLeftCss
  }
}
