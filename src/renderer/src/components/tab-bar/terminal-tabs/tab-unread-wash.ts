/**
 * The wash behind a tab with unread agent output. In a grid cell it takes the cell header's green (a
 * tint and a thin ring), so a green cell shows which of its tabs holds the unread output; elsewhere
 * it is the usual faint highlight.
 */
export function tabUnreadWashClassName(inGridCell: boolean): string {
  return inGridCell
    ? 'bg-grid-view-unread/15 ring-1 ring-inset ring-grid-view-unread'
    : 'bg-annotation-highlight/10'
}
