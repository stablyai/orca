type TabWindowTabsLookup = (windowKey: string) => { readonly tabIds: readonly string[] } | undefined

/** Window > Move Tab to New Window: off only where it cannot act, the only tab of a tab window. */
export function canMoveFocusedTabToNewWindow(
  tabWindowTabs: TabWindowTabsLookup | undefined,
  focusedWindowKey: string | null
): boolean {
  if (!tabWindowTabs || focusedWindowKey === null) {
    return false
  }
  const tabs = tabWindowTabs(focusedWindowKey)
  return !tabs || tabs.tabIds.length > 1
}
