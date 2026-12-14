/** A place that docks beside the session closes an overlay sidebar so the dock shows. A place that
 * opens a page leaves it open: the page slides over it alone, and Back returns to the sidebar.
 * Closing too would run the sidebar's slide under the page's push, stalling the tap mid-close. */
export function placeClosesSidebar(args: { sidebarDocked: boolean; placeDocks: boolean }): boolean {
  return !args.sidebarDocked && args.placeDocks
}
