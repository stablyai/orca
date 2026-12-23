import {
  forgetDrawnBrowserUrl,
  rememberDrawnBrowserUrl,
  rememberedDrawnBrowserUrl
} from '../browser/drawn-browser-url-memory'
import type { BridgeBrowserViewEnding } from '../mobile-web-shell/bridge/native-capabilities/bridge-browser-verbs'

// The page learns the address only when the tab goes on in the host's browser. A view that was hidden or replaced may
// be on another site, whose address the page has no use for.
export const CONTINUES_ON_HOST: ReadonlySet<BridgeBrowserViewEnding> = new Set([
  'streamed',
  'streamedFullScreen',
  'failed'
])

export type PlacedTab = {
  worktreeId: string
  // Absent when the served page does not name the tab; its page is not kept then.
  tabId: string | undefined
  // The host's address for the tab; once it changes, the page kept for the tab is out of date.
  hostUrl: string
}

/** Where a placed tab opens: the page the user left it on, or the host's address. */
export function placedTabUrl(hostId: string, { worktreeId, tabId, hostUrl }: PlacedTab): string {
  const kept = tabId && rememberedDrawnBrowserUrl(hostId, worktreeId, tabId, hostUrl)
  return kept || hostUrl
}

/** Keeps the page of a placed tab whose view ended, unless the tab goes on in the host's browser. */
export function keepPlacedTabUrl(
  hostId: string,
  { worktreeId, tabId, hostUrl }: PlacedTab,
  ending: BridgeBrowserViewEnding,
  url: string
): void {
  if (!tabId) {
    return
  }
  if (CONTINUES_ON_HOST.has(ending)) {
    forgetDrawnBrowserUrl(hostId, worktreeId, tabId)
  } else {
    rememberDrawnBrowserUrl(hostId, worktreeId, tabId, { url, hostUrl })
  }
}
