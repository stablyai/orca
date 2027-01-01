/** Where the browser's Done goes: back to the tab last shown before it, else its nearest
 *  neighbour. Null when it is the only tab, so Done is not offered with nowhere to go. The
 *  browser tab itself is left open, with its page and navigation state. */
export function browserDismissTarget<T extends { id: string }>(
  tabs: readonly T[],
  browserTabId: string,
  lastShownTabId: string | null
): T | null {
  const at = tabs.findIndex((tab) => tab.id === browserTabId)
  if (at === -1) {
    return null
  }
  const lastShown = tabs.find((tab) => tab.id === lastShownTabId && tab.id !== browserTabId)
  return lastShown ?? tabs[at - 1] ?? tabs[at + 1] ?? null
}
