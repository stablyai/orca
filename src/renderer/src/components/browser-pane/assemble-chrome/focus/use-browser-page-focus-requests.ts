import { useCallback, useEffect, useRef } from 'react'
import {
  consumeBrowserFocusRequest,
  ORCA_BROWSER_FOCUS_CANCEL_EVENT,
  ORCA_BROWSER_FOCUS_REQUEST_EVENT,
  readBrowserFocusEventPageId,
  type BrowserFocusRequestDetail
} from '../../host-guest/input/browser-focus'

/** Cancels a guest focus retry; returns whether the retry got to act. */
export type CancelGuestFocusRetry = (options?: { requeue?: boolean }) => boolean

/** Serve queued and live page focus requests for an active pane, and stop their retries on cancel. */
export function useBrowserPageFocusRequests({
  browserTabId,
  isActive,
  startGuestFocusRetry,
  startAddressBarFocusGrab,
  cancelAddressBarFocusGrab
}: {
  browserTabId: string
  isActive: boolean
  startGuestFocusRetry: (options: { firstAttempt: 'now' | 'next-frame' }) => CancelGuestFocusRetry
  startAddressBarFocusGrab: () => () => void
  cancelAddressBarFocusGrab: () => void
}): void {
  // One owner for retries started by a page focus request, whether consumed on mount or by the listener.
  const pageFocusRetryRef = useRef<CancelGuestFocusRetry | null>(null)
  const startPageFocusRetry = useCallback(
    (firstAttempt: 'now' | 'next-frame') => {
      pageFocusRetryRef.current?.({ requeue: false })
      const cancelRetry = startGuestFocusRetry({ firstAttempt })
      let result: boolean | null = null
      // Idempotent so a later cleanup cannot requeue a request a cancel already withdrew.
      const cancel: typeof cancelRetry = (options) => {
        if (pageFocusRetryRef.current === cancel) {
          pageFocusRetryRef.current = null
        }
        result ??= cancelRetry(options)
        return result
      }
      pageFocusRetryRef.current = cancel
      return cancel
    },
    [startGuestFocusRetry]
  )

  useEffect(() => {
    if (!isActive) {
      return
    }
    const focusTarget = consumeBrowserFocusRequest(browserTabId)
    if (!focusTarget) {
      return
    }
    if (focusTarget === 'address-bar') {
      return startAddressBarFocusGrab()
    }
    // Cancel the bar grab as well as its latch or remaining frames will steal page focus back.
    cancelAddressBarFocusGrab()
    // Why a frame first: focus can be queued before the pane mounts and is claimed here.
    const cancelGuestFocus = startPageFocusRetry('next-frame')
    return () => void cancelGuestFocus()
  }, [
    browserTabId,
    cancelAddressBarFocusGrab,
    isActive,
    startAddressBarFocusGrab,
    startPageFocusRetry
  ])

  useEffect(() => {
    if (!isActive) {
      return
    }
    const handleBrowserFocusRequest = (event: Event): void => {
      const detail = (event as CustomEvent<BrowserFocusRequestDetail>).detail
      if (!detail || detail.pageId !== browserTabId) {
        return
      }
      const focusTarget = consumeBrowserFocusRequest(browserTabId)
      if (!focusTarget) {
        return
      }
      if (focusTarget === 'address-bar') {
        // Palette requests need the same bounded retry against delayed focus theft as blank tabs.
        startAddressBarFocusGrab()
        return
      }
      cancelAddressBarFocusGrab()
      // Remote requests can arrive after mounting but before guest attachment; use the same wait path.
      cancelGuestFocus = startPageFocusRetry('now')
    }
    // Split navigation that moves on withdraws its request; a bar grab or guest retry must not steal focus back.
    const handleBrowserFocusCancel = (event: Event): void => {
      if (readBrowserFocusEventPageId(event) !== browserTabId) {
        return
      }
      cancelAddressBarFocusGrab()
      pageFocusRetryRef.current?.({ requeue: false })
    }
    let cancelGuestFocus: CancelGuestFocusRetry | null = null
    // Why: an already-active page never remounts, so listen for the event to consume the durable focus request immediately.
    window.addEventListener(ORCA_BROWSER_FOCUS_REQUEST_EVENT, handleBrowserFocusRequest)
    window.addEventListener(ORCA_BROWSER_FOCUS_CANCEL_EVENT, handleBrowserFocusCancel)
    return () => {
      window.removeEventListener(ORCA_BROWSER_FOCUS_REQUEST_EVENT, handleBrowserFocusRequest)
      window.removeEventListener(ORCA_BROWSER_FOCUS_CANCEL_EVENT, handleBrowserFocusCancel)
      cancelAddressBarFocusGrab()
      cancelGuestFocus?.()
    }
  }, [
    browserTabId,
    cancelAddressBarFocusGrab,
    isActive,
    startAddressBarFocusGrab,
    startPageFocusRetry
  ])
}
