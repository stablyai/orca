// A browser tab's session-row fields read from the guests main holds for its pages.

import { webContents } from 'electron'
import { redactBrowserMetadata } from '../../../../shared/browser/browser-metadata-redaction'
import type { RuntimeMobileSessionBrowserTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { readGuestNavigationState } from '../navigation/browser-guest-navigation-state'
import type { BrowserManager } from './browser-manager'

type Row = RuntimeMobileSessionBrowserTab

export type BrowserTabLiveRowFields = Required<Pick<Row, 'faviconUrl' | 'certificateFailure'>> &
  Pick<Row, 'audible' | 'audioMuted' | 'agentDriving'> &
  Partial<Pick<Row, 'url' | 'title' | 'loadError' | 'loading' | 'canGoBack' | 'canGoForward'>>

type Reads = Pick<
  BrowserManager,
  | 'getGuestWebContentsId'
  | 'getPageIdsOfTab'
  | 'getBrowserPageLoadError'
  | 'getBrowserPageRemoteTabFaviconUrl'
  | 'getBrowserPageCertificateFailure'
  | 'getBrowserPageAudioRowFields'
  | 'isAgentUsingPage'
>

/** The shown page's address, title, navigation, icon and certificate error; sound and the agent mark
 *  when any of the tab's pages has them, as its tab strip shows. */
export function readBrowserTabLiveRowFields(
  reads: Reads,
  browserTabId: string,
  shownPageId: string | null
): BrowserTabLiveRowFields {
  const pages = [
    ...new Set([...(shownPageId ? [shownPageId] : []), ...reads.getPageIdsOfTab(browserTabId)])
  ]
  const audio = pages.map((pageId) => reads.getBrowserPageAudioRowFields(pageId))
  return {
    ...(shownPageId ? readShownPage(reads, shownPageId) : null),
    faviconUrl: shownPageId ? reads.getBrowserPageRemoteTabFaviconUrl(shownPageId) : null,
    certificateFailure: shownPageId ? reads.getBrowserPageCertificateFailure(shownPageId) : null,
    ...(audio.some((fields) => fields.audible) ? { audible: true as const } : {}),
    ...(audio.some((fields) => fields.audioMuted) ? { audioMuted: true as const } : {}),
    ...(pages.some((pageId) => reads.isAgentUsingPage(pageId))
      ? { agentDriving: true as const }
      : {})
  }
}

/** A live page's address, title and navigation: saves keep no spinner and reach main later. */
function readShownPage(reads: Reads, browserPageId: string): Partial<Row> | null {
  const webContentsId = reads.getGuestWebContentsId(browserPageId)
  const guest = webContentsId === null ? undefined : webContents.fromId(webContentsId)
  if (!guest || guest.isDestroyed()) {
    return null
  }
  const loadError = reads.getBrowserPageLoadError(browserPageId)
  // Failed pages report chrome-error:// instead of the requested URL.
  const url = loadError?.validatedUrl ?? guest.getURL()
  const title = guest.getTitle()
  return redactBrowserMetadata({
    ...(url ? { url } : {}),
    ...(title ? { title } : {}),
    loadError,
    loading: guest.isLoadingMainFrame(),
    ...readGuestNavigationState(guest)
  })
}
