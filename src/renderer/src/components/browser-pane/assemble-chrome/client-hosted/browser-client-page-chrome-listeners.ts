import {
  browserNavigationLeavesFaviconOrigin,
  clientTabFavicon
} from '../../../../../../shared/browser/browser-favicon-url'
import { browserGuestFaviconReaderFor } from './browser-client-page-favicon-guest-read'
import {
  applyBrowserExtensionPageFavicon,
  isChromeExtensionPageUrl
} from '../../host-guest/metadata/browser-extension-page-favicon'
import { cachedBrowserGuestMetadata } from '../../host-guest/metadata/browser-guest-metadata-cache'
import {
  reportedBrowserGuestFavicons,
  type ReportedGuestFavicons
} from '../../host-guest/metadata/browser-guest-reported-favicons'
import type { BrowserTabPageState } from '../../describe-page/browser-page-types'

// The retained guest outlives its pane, so remember which document each guest's icon came from.
const faviconSourceByGuest = new WeakMap<
  Electron.WebviewTag,
  { documentUrl: string; guestReadUrl?: string; reported?: ReportedGuestFavicons | null }
>()

/** The favicon, address-bar dismissal and viewport preset a local page binds, for a desktop-hosted guest. */
export function bindBrowserClientPageChromeListeners(
  webview: Electron.WebviewTag,
  {
    browserPageId,
    updatePageState,
    publishFavicon,
    dismissAddressBarSuggestions,
    applyViewportPreset
  }: {
    browserPageId: string
    updatePageState: (tabId: string, updates: BrowserTabPageState) => void
    /** Other clients show the icon only once the runtime has it. */
    publishFavicon: (faviconUrl: string | null) => void
    dismissAddressBarSuggestions: () => void
    /** CDP overrides don't survive a cross-origin load, and the guest may have loaded while no pane showed it. */
    applyViewportPreset: (trigger: 'attach' | 'load') => void
  }
): {
  unbind: () => void
  /** Call once the page's stored URL is the guest's: the icon is also written to that URL's history row. */
  showMissedFavicon: () => void
} {
  const guestUrl = (): string | null => cachedBrowserGuestMetadata(webview)?.url ?? null
  let faviconRequestId = 0
  const clearFavicon = (): void => {
    faviconRequestId += 1
    faviconSourceByGuest.delete(webview)
    updatePageState(browserPageId, { faviconUrl: null })
    publishFavicon(null)
  }
  // The shown icon stays until the read settles; clearing it first would flicker here and on other clients.
  const showGuestReadFavicon = (documentUrl: string, guestReadUrl: string): void => {
    const requestId = ++faviconRequestId
    const reported = reportedBrowserGuestFavicons(webview)
    faviconSourceByGuest.set(webview, { documentUrl, guestReadUrl, reported })
    void browserGuestFaviconReaderFor(webview)
      .read(guestReadUrl, documentUrl)
      .then((icon) => {
        // A navigation or newer icon event since the read started owns the tab now.
        if (
          requestId === faviconRequestId &&
          !browserNavigationLeavesFaviconOrigin(documentUrl, guestUrl())
        ) {
          updatePageState(browserPageId, { faviconUrl: icon })
          publishFavicon(icon)
        }
      })
  }
  // Icon events fired while no pane listened are lost; drop an icon a background navigation left behind.
  const iconSource = faviconSourceByGuest.get(webview)
  if (iconSource && browserNavigationLeavesFaviconOrigin(iconSource.documentUrl, guestUrl())) {
    clearFavicon()
  } else if (
    iconSource?.guestReadUrl &&
    iconSource.reported === reportedBrowserGuestFavicons(webview)
  ) {
    // The last pane may have closed before this read settled.
    showGuestReadFavicon(iconSource.documentUrl, iconSource.guestReadUrl)
  }
  const showExtensionPageFavicon = (): void => {
    const requestId = ++faviconRequestId
    applyBrowserExtensionPageFavicon(
      browserPageId,
      () => requestId === faviconRequestId && isChromeExtensionPageUrl(guestUrl()),
      (icon) => {
        const documentUrl = guestUrl()
        if (documentUrl) {
          faviconSourceByGuest.set(webview, { documentUrl })
        }
        updatePageState(browserPageId, { faviconUrl: icon })
        publishFavicon(null)
      }
    )
  }
  const onFavicon = (event: { favicons?: string[] }): void => {
    const documentUrl = guestUrl()
    // The page's loopback is the remote machine's, but the tab strip loads the icon from this one.
    const favicon = clientTabFavicon(event.favicons, documentUrl)
    const isExtensionDocument = isChromeExtensionPageUrl(documentUrl)
    if (!favicon && isExtensionDocument) {
      showExtensionPageFavicon()
      return
    }
    if (documentUrl && favicon && 'guestReadUrl' in favicon) {
      showGuestReadFavicon(documentUrl, favicon.guestReadUrl)
      return
    }
    faviconRequestId += 1
    if (documentUrl) {
      const reported = reportedBrowserGuestFavicons(webview)
      faviconSourceByGuest.set(webview, { documentUrl, reported })
    }
    const faviconUrl = favicon && 'url' in favicon ? favicon.url : null
    updatePageState(browserPageId, { faviconUrl })
    publishFavicon(isExtensionDocument ? null : faviconUrl)
  }
  // A page can report its icon while no pane listens, or return to a site whose list Electron does not repeat.
  const showMissedFavicon = (): void => {
    const reported = reportedBrowserGuestFavicons(webview)
    if (
      reported &&
      faviconSourceByGuest.get(webview)?.reported !== reported &&
      !browserNavigationLeavesFaviconOrigin(reported.documentUrl, guestUrl())
    ) {
      onFavicon(reported)
    }
  }
  const onDidNavigate = (event: { url?: string }): void => {
    // This navigation may have started before the pane listened, or the old page showed its icon again since.
    const source = faviconSourceByGuest.get(webview)
    if (
      source &&
      event.url &&
      browserNavigationLeavesFaviconOrigin(source.documentUrl, event.url)
    ) {
      clearFavicon()
    }
    if (isChromeExtensionPageUrl(event.url)) {
      showExtensionPageFavicon()
    }
  }
  // Electron never repeats an unchanged icon list, so only a finished load tells that the icon may have changed.
  const onDidFinishLoad = (): void => {
    const source = faviconSourceByGuest.get(webview)
    if (
      source?.guestReadUrl &&
      !browserNavigationLeavesFaviconOrigin(source.documentUrl, guestUrl())
    ) {
      showGuestReadFavicon(source.documentUrl, source.guestReadUrl)
    }
    showMissedFavicon()
  }
  // Chromium sends no icon update for an icon-less page, so a cross-origin leave clears the old one.
  const onLeaveDocument = (
    event: Electron.DidStartNavigationEvent | Electron.DidRedirectNavigationEvent
  ): void => {
    if (
      event.isMainFrame &&
      !event.isInPlace &&
      event.url &&
      browserNavigationLeavesFaviconOrigin(guestUrl(), event.url)
    ) {
      clearFavicon()
    }
  }
  // Guests never send outside pointer events to the renderer, so a page click can't close suggestions otherwise.
  const onFocus = (): void => dismissAddressBarSuggestions()
  const onDomReady = (): void => applyViewportPreset('load')
  applyViewportPreset('attach')
  if (isChromeExtensionPageUrl(guestUrl())) {
    showExtensionPageFavicon()
  }
  webview.addEventListener('dom-ready', onDomReady)
  webview.addEventListener('did-navigate', onDidNavigate)
  webview.addEventListener('did-finish-load', onDidFinishLoad)
  webview.addEventListener('page-favicon-updated', onFavicon)
  webview.addEventListener('did-start-navigation', onLeaveDocument)
  webview.addEventListener('did-redirect-navigation', onLeaveDocument)
  webview.addEventListener('focus', onFocus)
  const unbind = (): void => {
    faviconRequestId += 1
    webview.removeEventListener('dom-ready', onDomReady)
    webview.removeEventListener('did-navigate', onDidNavigate)
    webview.removeEventListener('did-finish-load', onDidFinishLoad)
    webview.removeEventListener('page-favicon-updated', onFavicon)
    webview.removeEventListener('did-start-navigation', onLeaveDocument)
    webview.removeEventListener('did-redirect-navigation', onLeaveDocument)
    webview.removeEventListener('focus', onFocus)
  }
  return { unbind, showMissedFavicon }
}
