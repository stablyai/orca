// A browser tab's session-row fields read from the guests main holds for its pages.

import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { redactBrowserMetadata } from '../../../../shared/browser/browser-metadata-redaction'
import { getBrowserDisplayTitle } from '../../../../shared/browser/browser-display-title'
import type { RuntimeMobileSessionBrowserTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { isChromiumInternalErrorUrl } from './navigation/browser-main-frame-navigation'
import type { BrowserManager } from './browser-manager'

type Row = RuntimeMobileSessionBrowserTab

/** `faviconUrl` and the page fields are present only when the shown page has a live guest. */
export type BrowserTabLiveRowFields = Required<Pick<Row, 'certificateFailure'>> &
  Pick<Row, 'audible' | 'audioMuted'> &
  Partial<
    Pick<
      Row,
      'faviconUrl' | 'url' | 'title' | 'loadError' | 'loading' | 'canGoBack' | 'canGoForward'
    >
  >

export type LiveGuest = Pick<
  Electron.WebContents,
  'isDestroyed' | 'isCrashed' | 'getURL' | 'getTitle' | 'isLoadingMainFrame'
> & { navigationHistory: Pick<Electron.NavigationHistory, 'canGoBack' | 'canGoForward'> }

export type BrowserTabLiveRowReads = Pick<
  BrowserManager,
  | 'getPageIdsOfTab'
  | 'getBrowserPageLoadError'
  | 'getBrowserPageRemoteTabFaviconUrl'
  | 'getBrowserPageCertificateFailure'
  | 'getBrowserPageAudioRowFields'
  | 'isBrowserTabAudioMuted'
>

/** The page's guest when it has one; injected so this file stays free of electron. */
export type LiveGuestOf = (browserPageId: string) => LiveGuest | null

/** The shown page's address, title, navigation, icon and certificate error; sound when any of the
 *  tab's pages has it, as its tab strip shows. No agent mark: a window page's row never carried one. */
export function readBrowserTabLiveRowFields(
  reads: BrowserTabLiveRowReads,
  liveGuest: LiveGuestOf,
  browserTabId: string,
  shownPageId: string | null
): BrowserTabLiveRowFields {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return { certificateFailure: null }
  }
  const pages = [
    ...new Set([...(shownPageId ? [shownPageId] : []), ...reads.getPageIdsOfTab(browserTabId)])
  ]
  const audible = pages.some((pageId) => reads.getBrowserPageAudioRowFields(pageId).audible)
  return {
    ...(shownPageId ? readShownPage(reads, liveGuest(shownPageId), shownPageId) : null),
    certificateFailure: shownPageId ? reads.getBrowserPageCertificateFailure(shownPageId) : null,
    ...(audible ? { audible: true as const } : {}),
    // The tab's mute, kept while its pages are freed, as the window's tab strip keeps it.
    ...(reads.isBrowserTabAudioMuted(browserTabId) ? { audioMuted: true as const } : {})
  }
}

/** A live page's address, title, navigation and icon: saves keep no spinner and reach main later.
 *  A crashed page keeps its saved row (and its crash error). */
function readShownPage(
  reads: BrowserTabLiveRowReads,
  guest: LiveGuest | null,
  browserPageId: string
): Partial<Row> | null {
  if (!guest || guest.isDestroyed() || guest.isCrashed()) {
    return null
  }
  const loadError = reads.getBrowserPageLoadError(browserPageId)
  const address = guest.getURL()
  // An error page (or a reload leaving one) names chrome-error://, never the page's address.
  const onErrorPage = isChromiumInternalErrorUrl(address)
  const url = loadError?.validatedUrl ?? (onErrorPage ? '' : address)
  return redactBrowserMetadata({
    ...(url ? { url } : {}),
    // As the window titles a page: only a shown document, blank pages as New Tab.
    ...(url && !loadError && !onErrorPage
      ? { title: getBrowserDisplayTitle(guest.getTitle(), url) }
      : {}),
    loadError,
    loading: guest.isLoadingMainFrame(),
    canGoBack: guest.navigationHistory.canGoBack(),
    canGoForward: guest.navigationHistory.canGoForward(),
    faviconUrl: reads.getBrowserPageRemoteTabFaviconUrl(browserPageId)
  })
}
