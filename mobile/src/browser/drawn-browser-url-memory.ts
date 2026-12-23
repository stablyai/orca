// The drawn tab navigates on the phone, so the host's address for the tab stays where the tab opened. The session
// remounts the browser surface on every tab switch; this keeps the drawn page so the tab reopens where the user left it.
// In memory only: after a restart the tab opens at the host's address, as it always did.

const LIMIT = 40

export type DrawnBrowserPage = {
  url: string
  // The host's address for the tab at that moment. Once the host's page moves, the drawn page is out of date.
  hostUrl: string
}

const drawnPageByTab = new Map<string, DrawnBrowserPage>()

function tabKey(hostId: string, worktreeId: string, tabId: string): string {
  return JSON.stringify([hostId, worktreeId, tabId])
}

/** The page the drawn tab was on, or null when there is none or the host's page has moved since. */
export function rememberedDrawnBrowserUrl(
  hostId: string,
  worktreeId: string,
  tabId: string,
  hostUrl: string
): string | null {
  const page = drawnPageByTab.get(tabKey(hostId, worktreeId, tabId))
  return page?.hostUrl === hostUrl ? page.url : null
}

export function rememberDrawnBrowserUrl(
  hostId: string,
  worktreeId: string,
  tabId: string,
  page: DrawnBrowserPage
): void {
  const key = tabKey(hostId, worktreeId, tabId)
  drawnPageByTab.delete(key)
  drawnPageByTab.set(key, page)
  if (drawnPageByTab.size > LIMIT) {
    const oldest = drawnPageByTab.keys().next().value
    if (oldest !== undefined) {
      drawnPageByTab.delete(oldest)
    }
  }
}

/** Streaming moves the host's page itself, so its address is current again. */
export function forgetDrawnBrowserUrl(hostId: string, worktreeId: string, tabId: string): void {
  drawnPageByTab.delete(tabKey(hostId, worktreeId, tabId))
}
