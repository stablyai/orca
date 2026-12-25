const MAX_TABS = 256
const tabIds = new Set<string>()
const listeners = new Set<(tabId: string) => void>()

/**
 * A tab the window made for a CLI or phone create, which gives up after a few seconds: its start
 * must fail as fast as before, not run once the caller was told it failed.
 */
export function noteCallerAwaitedTab(tabId: string): void {
  tabIds.add(tabId)
  if (tabIds.size > MAX_TABS) {
    tabIds.delete(tabIds.values().next().value!)
  }
  listeners.forEach((listener) => listener(tabId))
}

export function isCallerAwaitedTab(tabId: string): boolean {
  return tabIds.has(tabId)
}

/** The window can ask for a tab's start before main learns who the tab is for. */
export function onCallerAwaitedTab(listener: (tabId: string) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
