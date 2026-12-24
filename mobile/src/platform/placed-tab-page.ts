import {
  forgetDrawnBrowserUrl,
  rememberDrawnBrowserUrl,
  rememberedDrawnBrowserPage
} from '../browser/drawn-browser-url-memory'
import type { MobileBrowserViewMode } from '../browser/screencast/browser-screencast-request-parameters'
import type {
  BridgeBrowserViewEnding,
  BridgeBrowserViewResult
} from '../mobile-web-shell/bridge/native-capabilities/bridge-browser-verbs'
import type { MobileBrowserDrawing, MobileLocalBrowserNetwork } from '../storage/preferences'

// The page learns the address only when the tab goes on in the host's browser. A view that was hidden or replaced may
// be on another site, whose address the page has no use for.
const CONTINUES_ON_HOST: ReadonlySet<BridgeBrowserViewEnding> = new Set([
  'streamed',
  'streamedFullScreen',
  'failed'
])

/** The network a drawn tab uses when the user picked none on the page. */
export function settingNetwork(drawing: MobileBrowserDrawing): MobileLocalBrowserNetwork {
  return drawing === 'phone' ? 'phone' : 'host'
}

export type PlacedTab = {
  worktreeId: string
  // Absent when the served page does not name the tab; its page is not kept then.
  tabId: string | undefined
  // The host's address for the tab; once it changes, the page kept for the tab is out of date.
  hostUrl: string
}

/**
 * Where a placed tab opens: the page the user left it on, or the host's address. The page reopens on the network
 * it was drawn on unless the user picked another. One from the phone's own network never goes through the host.
 */
export function placedTabStart(
  hostId: string,
  { worktreeId, tabId, hostUrl }: PlacedTab,
  picked: MobileLocalBrowserNetwork | undefined,
  setting: MobileLocalBrowserNetwork
): { url: string; network: MobileLocalBrowserNetwork } {
  const kept = tabId ? rememberedDrawnBrowserPage(hostId, worktreeId, tabId, hostUrl) : null
  if (!kept || (kept.network === 'phone' && picked === 'host')) {
    return { url: hostUrl, network: picked ?? setting }
  }
  return { url: kept.url, network: picked ?? kept.network }
}

/** Keeps the page of a placed tab whose view ended, unless the tab goes on in the host's browser. */
export function keepPlacedTabUrl(
  hostId: string,
  { worktreeId, tabId, hostUrl }: PlacedTab,
  ending: BridgeBrowserViewEnding,
  left: { url: string; network: MobileLocalBrowserNetwork }
): void {
  if (!tabId) {
    return
  }
  if (CONTINUES_ON_HOST.has(ending)) {
    forgetDrawnBrowserUrl(hostId, worktreeId, tabId)
  } else {
    rememberDrawnBrowserUrl(hostId, worktreeId, tabId, {
      url: left.url,
      network: left.network,
      hostUrl
    })
  }
}

/** What the served page is told when a placed tab's view ends. */
export function placedTabResult(
  ended: BridgeBrowserViewEnding,
  left: { viewMode: MobileBrowserViewMode; url: string } | undefined
): BridgeBrowserViewResult {
  return {
    ended,
    ...(left ? { viewMode: left.viewMode } : {}),
    ...(left && CONTINUES_ON_HOST.has(ended) ? { url: left.url } : {})
  }
}
