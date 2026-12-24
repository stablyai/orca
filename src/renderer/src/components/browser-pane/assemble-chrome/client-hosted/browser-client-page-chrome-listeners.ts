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
import type { BrowserTabPageState } from '../../describe-page/browser-page-types'

// The retained guest outlives its pane, so remember which document each guest's icon came from.
const faviconDocumentUrlByGuest = new WeakMap<Electron.WebviewTag, string>()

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
): () => void {
  const guestUrl = (): string | null => cachedBrowserGuestMetadata(webview)?.url ?? null
  let extensionFaviconRequestId = 0
  let guestFaviconRequestId = 0
  const clearFavicon = (): void => {
    extensionFaviconRequestId += 1
    guestFaviconRequestId += 1
    faviconDocumentUrlByGuest.delete(webview)
    updatePageState(browserPageId, { faviconUrl: null })
    publishFavicon(null)
  }
  // Icon events fired while no pane listened are lost; drop an icon a background navigation left behind.
  const iconDocumentUrl = faviconDocumentUrlByGuest.get(webview)
  if (iconDocumentUrl && browserNavigationLeavesFaviconOrigin(iconDocumentUrl, guestUrl())) {
    clearFavicon()
  }
  const showExtensionPageFavicon = (): void => {
    const requestId = ++extensionFaviconRequestId
    applyBrowserExtensionPageFavicon(
      browserPageId,
      () => requestId === extensionFaviconRequestId && isChromeExtensionPageUrl(guestUrl()),
      (icon) => {
        const documentUrl = guestUrl()
        if (documentUrl) {
          faviconDocumentUrlByGuest.set(webview, documentUrl)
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
    const faviconUrl = favicon && 'url' in favicon ? favicon.url : null
    const isExtensionDocument = isChromeExtensionPageUrl(documentUrl)
    if (!favicon && isExtensionDocument) {
      guestFaviconRequestId += 1
      showExtensionPageFavicon()
      return
    }
    extensionFaviconRequestId += 1
    const guestRequestId = ++guestFaviconRequestId
    if (documentUrl) {
      faviconDocumentUrlByGuest.set(webview, documentUrl)
    }
    updatePageState(browserPageId, { faviconUrl })
    publishFavicon(isExtensionDocument ? null : faviconUrl)
    if (favicon && 'guestReadUrl' in favicon && documentUrl) {
      void browserGuestFaviconReaderFor(webview)
        .read(favicon.guestReadUrl)
        .then((icon) => {
          // A navigation or newer icon event since the read started owns the tab now.
          if (
            icon &&
            guestRequestId === guestFaviconRequestId &&
            !browserNavigationLeavesFaviconOrigin(documentUrl, guestUrl())
          ) {
            updatePageState(browserPageId, { faviconUrl: icon })
            publishFavicon(icon)
          }
        })
    }
  }
  const onDidNavigate = (event: { url?: string }): void => {
    if (isChromeExtensionPageUrl(event.url)) {
      showExtensionPageFavicon()
    }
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
  webview.addEventListener('page-favicon-updated', onFavicon)
  webview.addEventListener('did-start-navigation', onLeaveDocument)
  webview.addEventListener('did-redirect-navigation', onLeaveDocument)
  webview.addEventListener('focus', onFocus)
  return () => {
    extensionFaviconRequestId += 1
    guestFaviconRequestId += 1
    webview.removeEventListener('dom-ready', onDomReady)
    webview.removeEventListener('did-navigate', onDidNavigate)
    webview.removeEventListener('page-favicon-updated', onFavicon)
    webview.removeEventListener('did-start-navigation', onLeaveDocument)
    webview.removeEventListener('did-redirect-navigation', onLeaveDocument)
    webview.removeEventListener('focus', onFocus)
  }
}
