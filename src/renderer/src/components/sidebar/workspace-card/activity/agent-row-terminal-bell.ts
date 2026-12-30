/** Pane keys are `${tabId}:${leafId}`; a tab's terminal bell marker lives under its tab id. */
export function terminalBellUnreadForPane(
  unreadTerminalTabs: Readonly<Record<string, unknown>> | undefined,
  paneKey: string
): boolean {
  const separator = paneKey.indexOf(':')
  if (separator <= 0) {
    return false
  }
  return isTerminalBellMarkerUnread(unreadTerminalTabs?.[paneKey.slice(0, separator)])
}

/** True for any live bell marker the tab strip would show; cleared markers are false or absent. */
export function isTerminalBellMarkerUnread(marker: unknown): boolean {
  return marker !== undefined && marker !== false
}

/** The tab id part of `${tabId}:${leafId}`, or '' for a key that names no tab. */
export function terminalBellTabId(paneKey: string): string {
  const separator = paneKey.indexOf(':')
  return separator > 0 ? paneKey.slice(0, separator) : ''
}

/** One stable snapshot per marker map and root list, so useSyncExternalStore does not re-render
 *  forever when the bell map has not changed. */
export function createBellUnreadByPaneKeySelector(roots: readonly string[]) {
  let previous: Readonly<Record<string, unknown>> | undefined
  let result: Readonly<Record<string, boolean>> | undefined
  return (unreadTerminalTabs: Readonly<Record<string, unknown>>): Readonly<Record<string, boolean>> | undefined => {
    if (unreadTerminalTabs === previous) {
      return result
    }
    previous = unreadTerminalTabs
    const entries = roots.map(
      (key) =>
        [key, isTerminalBellMarkerUnread(unreadTerminalTabs[terminalBellTabId(key)])] as const
    )
    result = entries.some(([, unread]) => unread) ? Object.fromEntries(entries) : undefined
    return result
  }
}
