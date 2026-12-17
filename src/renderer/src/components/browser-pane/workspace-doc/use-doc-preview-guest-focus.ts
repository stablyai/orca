import { useEffect, useRef, type MutableRefObject } from 'react'
import {
  isTabStripPointerGestureActive,
  onTabStripPointerGestureRelease
} from '../../tab-bar/strip/tab-strip-pointer-gesture'
import { useWebviewDragPassthroughActive } from '../host-guest/drag/use-webview-drag-passthrough-active'
import { isWebviewDragPassthroughActive } from '../host-guest/drag/webview-drag-passthrough'
import {
  consumeBrowserFocusRequest,
  ORCA_BROWSER_FOCUS_CANCEL_EVENT,
  ORCA_BROWSER_FOCUS_REQUEST_EVENT,
  readBrowserFocusEventPageId
} from '../host-guest/input/browser-focus'

const GUEST_FOCUS_FRAMES = 10

/** Hand off to attached preview guests, including replacements after re-mint; window re-entry must yield to user-claimed focus. */
export function useDocPreviewGuestFocus({
  webviewRef,
  holdsGuestFocus,
  ready,
  previewId,
  remintCount
}: {
  webviewRef: MutableRefObject<Electron.WebviewTag | null>
  holdsGuestFocus: boolean
  ready: boolean
  previewId: string
  remintCount: number
}): void {
  const dragPassthroughActive = useWebviewDragPassthroughActive(holdsGuestFocus)
  const offeredPreviewKeyRef = useRef<string | null>(null)

  useEffect(() => {
    if (!holdsGuestFocus || !ready) {
      offeredPreviewKeyRef.current = null
      return
    }
    if (dragPassthroughActive) {
      return
    }
    const previewKey = `${previewId}:${remintCount}`
    const alreadyOffered = offeredPreviewKeyRef.current === previewKey
    let frameId = 0
    let attempts = 0
    let claimedOnly = false
    let offerPending = false
    let unsubscribeGestureRelease: (() => void) | null = null
    const focusGuest = (): void => {
      offerPending = false
      const webview = webviewRef.current
      attempts += 1
      // Window re-entry can follow a tab click; never reclaim focus from the reader’s chosen target.
      if (
        claimedOnly &&
        document.activeElement !== document.body &&
        document.activeElement !== webview
      ) {
        return
      }
      try {
        offeredPreviewKeyRef.current = previewKey
        webview?.focus()
      } catch {
        // Why swallowed: WebViewElement.focus() reads null internals once the guest is destroyed.
        return
      }
      // Ready can precede layout/attachment; retry briefly until the guest accepts focus.
      if (document.activeElement !== webview && attempts < GUEST_FOCUS_FRAMES) {
        offerPending = true
        frameId = window.requestAnimationFrame(focusGuest)
      }
    }
    const offerFocus = (yieldToOtherClaims: boolean): void => {
      window.cancelAnimationFrame(frameId)
      attempts = 0
      claimedOnly = yieldToOtherClaims
      offerPending = true
      frameId = window.requestAnimationFrame(focusGuest)
    }
    // Why assertive on first handoff only: passthrough-only restarts (e.g., divider resize) must yield to user-claimed inputs.
    // Defer while a tab-strip pointer gesture is open so pointerdown focusGroup() cannot blur a drag before threshold.
    if (isTabStripPointerGestureActive()) {
      unsubscribeGestureRelease = onTabStripPointerGestureRelease(() => {
        unsubscribeGestureRelease?.()
        unsubscribeGestureRelease = null
        if (!isWebviewDragPassthroughActive() && document.hasFocus()) {
          offerFocus(alreadyOffered)
        }
      })
    } else if (document.hasFocus()) {
      offerFocus(alreadyOffered)
    }
    // A press in the embedder owns focus until release: guest focus blurs the window, which ends divider drags.
    let pressed = false
    let offerOnRelease = false
    // Window focus returns to the embedder after app switching; offer unclaimed focus back to the guest.
    const reofferFocus = (): void => {
      if (pressed || isTabStripPointerGestureActive()) {
        offerOnRelease = true
        return
      }
      offerFocus(true)
    }
    const onPress = (): void => {
      pressed = true
      // Any offer still waiting for its frame must wait until release so guest focus cannot blur an active press or drag.
      if (offerPending) {
        window.cancelAnimationFrame(frameId)
        offerPending = false
        offerOnRelease = true
      }
    }
    const onRelease = (): void => {
      pressed = false
      if (offerOnRelease) {
        offerOnRelease = false
        offerFocus(true)
      }
    }
    // A release that lands in another app never arrives; the blur it follows ends the press and any pending offer.
    const onWindowBlur = (): void => {
      pressed = false
      offerOnRelease = false
      unsubscribeGestureRelease?.()
      unsubscribeGestureRelease = null
      if (offerPending) {
        window.cancelAnimationFrame(frameId)
        offerPending = false
      }
    }
    // Split navigation names this page as a browser focus target; a preview has no address bar, so focus the document.
    const onFocusRequest = (event: Event): void => {
      if (
        readBrowserFocusEventPageId(event) === previewId &&
        consumeBrowserFocusRequest(previewId) !== null
      ) {
        offerFocus(false)
      }
    }
    const onFocusCancel = (event: Event): void => {
      if (readBrowserFocusEventPageId(event) === previewId && offerPending) {
        window.cancelAnimationFrame(frameId)
        offerPending = false
      }
    }
    window.addEventListener(ORCA_BROWSER_FOCUS_REQUEST_EVENT, onFocusRequest)
    window.addEventListener(ORCA_BROWSER_FOCUS_CANCEL_EVENT, onFocusCancel)
    window.addEventListener('focus', reofferFocus)
    window.addEventListener('blur', onWindowBlur)
    window.addEventListener('pointerdown', onPress, true)
    window.addEventListener('pointerup', onRelease, true)
    window.addEventListener('pointercancel', onRelease, true)
    return () => {
      unsubscribeGestureRelease?.()
      window.removeEventListener(ORCA_BROWSER_FOCUS_REQUEST_EVENT, onFocusRequest)
      window.removeEventListener(ORCA_BROWSER_FOCUS_CANCEL_EVENT, onFocusCancel)
      window.removeEventListener('focus', reofferFocus)
      window.removeEventListener('blur', onWindowBlur)
      window.removeEventListener('pointerdown', onPress, true)
      window.removeEventListener('pointerup', onRelease, true)
      window.removeEventListener('pointercancel', onRelease, true)
      window.cancelAnimationFrame(frameId)
    }
  }, [dragPassthroughActive, holdsGuestFocus, previewId, ready, remintCount, webviewRef])
}
