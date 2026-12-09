import { useEffect, type MutableRefObject, type RefObject } from 'react'
import {
  nextBrowserPageZoomLevel,
  type BrowserPageZoomCommand
} from '../../../../../shared/browser/site-settings/browser-page-zoom'
import { addBrowserPageZoomEventListener } from '../host-guest/viewport/browser-page-zoom'
import { useBrowserPageZoomFeedback } from '../host-guest/viewport/use-browser-page-zoom-feedback'
import type { BrowserPageFeedbackBadgeHandle } from '../assemble-chrome/feedback/browser-page-feedback-badge'

/** Zooms the focused document preview guest without persisting per-site state or changing UI zoom. */
export function useDocPreviewZoom({
  previewId,
  isActive,
  isActiveRef,
  webviewRef
}: {
  previewId: string
  isActive: boolean
  isActiveRef: MutableRefObject<boolean>
  webviewRef: MutableRefObject<Electron.WebviewTag | null>
}): RefObject<BrowserPageFeedbackBadgeHandle | null> {
  const { feedbackBadgeRef, showBrowserZoomFeedback } = useBrowserPageZoomFeedback()

  useEffect(() => {
    if (!isActive) {
      return
    }
    const handleZoom = ({ browserPageId, direction }: BrowserPageZoomCommand): void => {
      if (browserPageId !== previewId || !isActiveRef.current) {
        return
      }
      const webview = webviewRef.current
      if (!webview || !webview.isConnected) {
        return
      }
      let next: number
      try {
        next =
          direction === 'reset'
            ? window.api.ui.getZoomLevel()
            : nextBrowserPageZoomLevel(webview.getZoomLevel(), direction)
        webview.setZoomLevel(next)
      } catch {
        // getZoomLevel/setZoomLevel throw before dom-ready or if the guest detaches.
        return
      }
      showBrowserZoomFeedback(next)
    }
    const removeGuestListener = window.api.ui.onZoomBrowserPage(handleZoom)
    const removeLocalListener = addBrowserPageZoomEventListener(handleZoom)
    return () => {
      removeGuestListener()
      removeLocalListener()
    }
  }, [isActive, isActiveRef, previewId, showBrowserZoomFeedback, webviewRef])

  return feedbackBadgeRef
}
