import { cachedBrowserGuestMetadata } from '@/lib/browser/guest/browser-guest-metadata-cache'
import type { Dispatch, MutableRefObject, RefObject, SetStateAction } from 'react'
import type { BrowserSlice } from '@/store/slices/browser/browser-slice-contract'
import {
  normalizeBrowserNavigationUrl,
  redactKagiSessionToken
} from '../../../../../../shared/browser/navigation/browser-url'
import type { BrowserLoadError } from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import { BROWSER_GUEST_RECOVERY_ERROR_CODE } from '@/lib/browser/guest/browser-page-guest-recovery'
import { rememberLiveBrowserUrl } from '@/lib/browser/navigation/live-browser-url-registry'
import {
  INITIAL_BROWSER_OVERLAY_VIEWPORT,
  type BrowserOverlayViewport
} from '../../describe-page/browser-annotation-geometry'
import { consumeBrowserAnnotationViewportMessage } from '../../annotate/viewport/browser-annotation-viewport-message'
import { getBrowserDisplayTitle } from '../../../../../../shared/browser/browser-display-title'
import { isChromiumErrorPage, toDisplayUrl } from '../../describe-page/browser-page-url-display'
import {
  browserNavigationLeavesFaviconOrigin,
  pickDisplayableFaviconUrl
} from '../../../../../../shared/browser/browser-favicon-url'
import {
  applyBrowserExtensionPageFavicon,
  isChromeExtensionPageUrl
} from '../metadata/browser-extension-page-favicon'
import type {
  BrowserPageNavigateEvent,
  BrowserPageRecoveryNavigationValidation,
  BrowserPageUrlSetter,
  BrowserTabPageState
} from '../../describe-page/browser-page-types'

export type BrowserPageWebviewNavigationHandlersArgs = {
  webview: Electron.WebviewTag
  browserTabId: string
  browserTabUrl: string
  invalidateBrowserAnnotationDocumentRef: MutableRefObject<(newDocument?: boolean) => void>
  recoveryNavigationValidationRef: MutableRefObject<BrowserPageRecoveryNavigationValidation | null>
  activeLoadFailureRef: MutableRefObject<BrowserLoadError | null>
  lastKnownWebviewUrlRef: MutableRefObject<string | null>
  addressBarInputRef: RefObject<HTMLInputElement | null>
  onSetUrlRef: MutableRefObject<BrowserPageUrlSetter>
  onUpdatePageStateRef: MutableRefObject<(tabId: string, updates: BrowserTabPageState) => void>
  addBrowserHistoryEntryRef: MutableRefObject<BrowserSlice['addBrowserHistoryEntry']>
  faviconUrlRef: MutableRefObject<string | null>
  setAddressBarValue: Dispatch<SetStateAction<string>>
  annotationViewportBridgeTokenRef: MutableRefObject<string>
  setBrowserOverlayViewport: Dispatch<SetStateAction<BrowserOverlayViewport>>
}

export type BrowserPageWebviewNavigationHandlers = {
  handleDidStartNavigation: (event: Electron.DidStartNavigationEvent) => void
  handleDidRedirectNavigation: (event: Electron.DidRedirectNavigationEvent) => void
  handleFullDidNavigate: (event: BrowserPageNavigateEvent) => void
  handleDidNavigateInPage: (event: BrowserPageNavigateEvent) => boolean
  handleTitleUpdate: (event: { title?: string }, isNewVisit: boolean) => void
  handleFaviconUpdate: (event: { favicons?: string[] }) => void
  handleAnnotationViewportMessage: (event: { message?: string }) => void
}

/** Observe main-document starts, including page-initiated navigation; did-start-loading also includes iframe loads. */
export function isPageDocumentNavigationStart(event: {
  isMainFrame: boolean
  isInPlace: boolean
}): boolean {
  return event.isMainFrame && !event.isInPlace
}

export function createBrowserPageWebviewNavigationHandlers({
  webview,
  browserTabId,
  browserTabUrl,
  invalidateBrowserAnnotationDocumentRef,
  recoveryNavigationValidationRef,
  activeLoadFailureRef,
  lastKnownWebviewUrlRef,
  addressBarInputRef,
  onSetUrlRef,
  onUpdatePageStateRef,
  addBrowserHistoryEntryRef,
  faviconUrlRef,
  setAddressBarValue,
  annotationViewportBridgeTokenRef,
  setBrowserOverlayViewport
}: BrowserPageWebviewNavigationHandlersArgs): BrowserPageWebviewNavigationHandlers {
  let visitPending = true
  const clearFaviconIfOriginChanges = (
    event: Electron.DidStartNavigationEvent | Electron.DidRedirectNavigationEvent
  ): void => {
    if (!event.isMainFrame || event.isInPlace || !event.url) {
      return
    }
    const browserStartedUrl = redactKagiSessionToken(event.url)
    const startedUrl = normalizeBrowserNavigationUrl(browserStartedUrl) ?? browserStartedUrl
    // The cached committed URL still describes the departing document after src receives a destination.
    const committedUrl = cachedBrowserGuestMetadata(webview)?.url ?? null
    if (browserNavigationLeavesFaviconOrigin(committedUrl, startedUrl)) {
      faviconUrlRef.current = null
      onUpdatePageStateRef.current(browserTabId, { faviconUrl: null })
    }
  }

  const handleDidStartNavigation = (event: Electron.DidStartNavigationEvent): void => {
    if (!isPageDocumentNavigationStart(event) || !event.url) {
      return
    }
    // Same-URL reloads replace the document too; in-place updates are judged once they commit.
    invalidateBrowserAnnotationDocumentRef.current(true)
    setBrowserOverlayViewport(INITIAL_BROWSER_OVERLAY_VIEWPORT)
    const pendingRecoveryNavigation = recoveryNavigationValidationRef.current
    const browserStartedUrl = redactKagiSessionToken(event.url)
    const startedUrl = normalizeBrowserNavigationUrl(browserStartedUrl) ?? browserStartedUrl
    if (pendingRecoveryNavigation?.targetUrl === startedUrl) {
      pendingRecoveryNavigation.started = true
    }
    // Clear only across origins; same-site loads may never reannounce an unchanged favicon list.
    clearFaviconIfOriginChanges(event)
  }

  const handleDidRedirectNavigation = (event: Electron.DidRedirectNavigationEvent): void => {
    clearFaviconIfOriginChanges(event)
  }

  const handleDidNavigate = (
    event: { url?: string; isMainFrame?: boolean },
    persistUrl = true,
    preserveLoadError = false
  ): boolean => {
    if (event.isMainFrame === false) {
      return false
    }
    const currentUrl = event.url ?? cachedBrowserGuestMetadata(webview)?.url ?? 'about:blank'
    if (isChromiumErrorPage(currentUrl)) {
      return false
    }
    const browserModelUrl = redactKagiSessionToken(currentUrl)
    const normalizedBrowserModelUrl =
      normalizeBrowserNavigationUrl(browserModelUrl) ?? browserModelUrl
    // In-place route changes swap content, but fragment-only updates (scroll spies, anchors) keep the layout.
    if (lastKnownWebviewUrlRef.current?.split('#')[0] !== normalizedBrowserModelUrl.split('#')[0]) {
      invalidateBrowserAnnotationDocumentRef.current()
    }
    const urlChanged = lastKnownWebviewUrlRef.current !== normalizedBrowserModelUrl
    lastKnownWebviewUrlRef.current = normalizedBrowserModelUrl
    rememberLiveBrowserUrl(browserTabId, browserModelUrl)
    // Same-URL history updates can arrive after blur while the bar still holds a draft.
    if (urlChanged && document.activeElement !== addressBarInputRef.current) {
      setAddressBarValue(toDisplayUrl(browserModelUrl))
    }
    if (persistUrl && urlChanged) {
      onSetUrlRef.current(browserTabId, browserModelUrl, { preserveLoadError })
    }
    return urlChanged
  }

  const currentGuestUrl = (): string | null => cachedBrowserGuestMetadata(webview)?.url ?? null
  const showExtensionPageFavicon = (): void => {
    applyBrowserExtensionPageFavicon(
      browserTabId,
      () => isChromeExtensionPageUrl(currentGuestUrl()),
      (icon) => {
        faviconUrlRef.current = icon
        onUpdatePageStateRef.current(browserTabId, { faviconUrl: icon })
      }
    )
  }

  const handleFullDidNavigate = (event: { url?: string; isMainFrame?: boolean }): void => {
    if (event.isMainFrame !== false && isChromeExtensionPageUrl(event.url)) {
      showExtensionPageFavicon()
    }
    const pendingRecoveryNavigation = recoveryNavigationValidationRef.current
    if (event.isMainFrame !== false && pendingRecoveryNavigation?.started) {
      pendingRecoveryNavigation.committed = true
    }
    const preserveRecoveryError =
      activeLoadFailureRef.current?.code === BROWSER_GUEST_RECOVERY_ERROR_CODE
    if (!preserveRecoveryError) {
      activeLoadFailureRef.current = null
    }
    visitPending = true
    handleDidNavigate(event, true, preserveRecoveryError)
  }

  const handleDidNavigateInPage = (event: BrowserPageNavigateEvent): boolean => {
    const preserveRecoveryError =
      activeLoadFailureRef.current?.code === BROWSER_GUEST_RECOVERY_ERROR_CODE
    const urlChanged = handleDidNavigate(event, !preserveRecoveryError)
    if (urlChanged) {
      visitPending = true
    }
    return urlChanged
  }

  const handleTitleUpdate = (event: { title?: string }, isNewVisit: boolean): void => {
    const currentUrl = cachedBrowserGuestMetadata(webview)?.url || browserTabUrl
    const browserModelUrl = redactKagiSessionToken(currentUrl)
    const title = getBrowserDisplayTitle(event.title, browserModelUrl)
    addBrowserHistoryEntryRef.current(browserModelUrl, title, faviconUrlRef.current, {
      bump: visitPending || isNewVisit
    })
    visitPending = false
  }

  const handleFaviconUpdate = (event: { favicons?: string[] }): void => {
    const favicon = pickDisplayableFaviconUrl(event.favicons)
    if (!favicon && isChromeExtensionPageUrl(currentGuestUrl())) {
      showExtensionPageFavicon()
      return
    }
    faviconUrlRef.current = favicon
    onUpdatePageStateRef.current(browserTabId, { faviconUrl: faviconUrlRef.current })
  }

  const handleAnnotationViewportMessage = (event: { message?: string }): void => {
    consumeBrowserAnnotationViewportMessage(
      event,
      annotationViewportBridgeTokenRef.current,
      setBrowserOverlayViewport
    )
  }

  return {
    handleDidStartNavigation,
    handleDidRedirectNavigation,
    handleFullDidNavigate,
    handleDidNavigateInPage,
    handleTitleUpdate,
    handleFaviconUpdate,
    handleAnnotationViewportMessage
  }
}
