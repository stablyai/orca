// The drawn tab navigates on the phone, so the host's address for the tab stays where the tab opened. The session
// remounts the browser surface on every tab switch; this keeps the drawn page so the tab reopens where the user left it.
// In memory only: after a restart the tab opens at the host's address, as it always did.

const LIMIT = 40
const drawnUrlByTab = new Map<string, string>()

function tabKey(hostId: string, worktreeId: string, tabId: string): string {
  return JSON.stringify([hostId, worktreeId, tabId])
}

export function rememberedDrawnBrowserUrl(
  hostId: string,
  worktreeId: string,
  tabId: string
): string | null {
  return drawnUrlByTab.get(tabKey(hostId, worktreeId, tabId)) ?? null
}

export function rememberDrawnBrowserUrl(
  hostId: string,
  worktreeId: string,
  tabId: string,
  url: string
): void {
  const key = tabKey(hostId, worktreeId, tabId)
  drawnUrlByTab.delete(key)
  drawnUrlByTab.set(key, url)
  if (drawnUrlByTab.size > LIMIT) {
    const oldest = drawnUrlByTab.keys().next().value
    if (oldest !== undefined) {
      drawnUrlByTab.delete(oldest)
    }
  }
}

/** Streaming moves the host's page itself, so its address is current again. */
export function forgetDrawnBrowserUrl(hostId: string, worktreeId: string, tabId: string): void {
  drawnUrlByTab.delete(tabKey(hostId, worktreeId, tabId))
}
