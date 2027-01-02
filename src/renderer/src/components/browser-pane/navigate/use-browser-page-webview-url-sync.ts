import {
  issueBrowserGuestNavigation,
  cachedBrowserGuestMetadata
} from '@/lib/browser/guest/browser-guest-metadata-cache'
import { useEffect, useLayoutEffect, type MutableRefObject, type RefObject } from 'react'
import { useAppStore } from '@/store/index'
import { redactKagiSessionToken } from '#shared/browser/navigation/browser-url'
import { ORCA_BROWSER_BLANK_URL } from '#shared/browser/browser-blank-page'
import { normalizeBrowserGuestSrc } from '#shared/browser/extensions/browser-extension-url'
import {
  applyBrowserPageViewportLayout,
  syncBrowserPageChromeInset
} from '@/lib/browser/guest/browser-page-viewport'
import { clearParkedBrowserPageNavigation } from '@/lib/browser/navigation/live-browser-url-registry'
import { setWebviewAddress } from './set-webview-address'

export function useBrowserPageWebviewUrlSync({
  browserTabId,
  browserTabUrl,
  workspaceId,
  isActive,
  isPaintable,
  slotViewport,
  webviewRef,
  chromeHeaderRef,
  lastKnownWebviewUrlRef,
  keepAddressBarFocusRef,
  addressBarInputRef,
  focusWebviewNow
}: {
  browserTabId: string
  browserTabUrl: string
  workspaceId: string
  isActive: boolean
  isPaintable: boolean
  slotViewport: HTMLDivElement | null
  webviewRef: MutableRefObject<Electron.WebviewTag | null>
  chromeHeaderRef: RefObject<HTMLDivElement | null>
  lastKnownWebviewUrlRef: MutableRefObject<string | null>
  keepAddressBarFocusRef: MutableRefObject<boolean>
  addressBarInputRef: RefObject<HTMLInputElement | null>
  focusWebviewNow: () => boolean
}): void {
  useLayoutEffect(() => {
    applyBrowserPageViewportLayout(browserTabId, { paintable: isPaintable, active: isActive })
    const syncChromeInset = (): void => {
      const header = chromeHeaderRef.current
      if (!header) {
        return
      }
      syncBrowserPageChromeInset(browserTabId, header.offsetHeight)
    }
    syncChromeInset()
    const resizeObserver =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(syncChromeInset)
    const header = chromeHeaderRef.current
    if (header) {
      resizeObserver?.observe(header)
    }
    return () => {
      resizeObserver?.disconnect()
    }
    // Why: a replacement slot root needs visibility and chrome inset re-applied.
  }, [browserTabId, chromeHeaderRef, isActive, isPaintable, slotViewport])

  useEffect(() => {
    const webview = webviewRef.current
    if (!webview || webview.dataset.orcaAttachPending) {
      return
    }
    clearParkedBrowserPageNavigation(browserTabId)
    const page = useAppStore
      .getState()
      .browserPagesByWorkspace[workspaceId]?.find((page) => page.id === browserTabId)
    if (!page) {
      return
    }
    // Attach can adopt a retained document before this render's URL effect runs.
    const normalizedUrl = normalizeBrowserGuestSrc(page.url)
    if (!normalizedUrl) {
      return
    }
    // Why: navigation events set both the store URL and this ref; a match means the change came from navigation, so skip to avoid a redirect infinite loop.
    if (lastKnownWebviewUrlRef.current === normalizedUrl) {
      return
    }
    const liveUrl = cachedBrowserGuestMetadata(webview)?.url || null
    const normalizedLiveUrl = liveUrl ? (normalizeBrowserGuestSrc(liveUrl) ?? liveUrl) : null
    const declaredSrc = redactKagiSessionToken(webview.getAttribute('src') ?? '')
    const alreadyAtTarget =
      normalizedLiveUrl !== null
        ? normalizedLiveUrl === normalizedUrl
        : redactKagiSessionToken(webview.src) === normalizedUrl || declaredSrc === normalizedUrl
    if (!alreadyAtTarget) {
      lastKnownWebviewUrlRef.current = normalizedUrl
      issueBrowserGuestNavigation(webview, () => {
        setWebviewAddress(webview, normalizedUrl)
      })
      if (normalizedUrl !== ORCA_BROWSER_BLANK_URL) {
        keepAddressBarFocusRef.current = false
        if (document.activeElement === addressBarInputRef.current) {
          focusWebviewNow()
        }
      }
    }
  }, [
    addressBarInputRef,
    browserTabId,
    browserTabUrl,
    focusWebviewNow,
    keepAddressBarFocusRef,
    lastKnownWebviewUrlRef,
    slotViewport,
    webviewRef,
    workspaceId
  ])
}
