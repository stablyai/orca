import { useEffect, useRef, type MutableRefObject, type RefObject } from 'react'
import {
  browserPageZoomLevelToPercent,
  nextBrowserPageZoomLevel,
  type BrowserPageZoomCommand,
  type BrowserPageZoomDirection
} from '../../../../../shared/browser/site-settings/browser-page-zoom'
import { zoomLevelToPercent } from '../../../../../shared/app-lifecycle/windows/ui-zoom-level'
import { addBrowserPageZoomEventListener } from '../host-guest/viewport/browser-page-zoom'
import { resetBrowserPinchZoom } from '../host-guest/viewport/browser-pinch-zoom'
import type { BrowserPageFeedbackBadgeHandle } from '../assemble-chrome/feedback/browser-page-feedback-badge'

/** Reset displays exact app zoom (e.g. 120%) instead of snapping to Chrome's page-zoom presets. */
export function docPreviewZoomBadgePercent(
  level: number,
  direction: BrowserPageZoomDirection
): number {
  return direction === 'reset' ? zoomLevelToPercent(level) : browserPageZoomLevelToPercent(level)
}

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
  const feedbackBadgeRef = useRef<BrowserPageFeedbackBadgeHandle>(null)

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
      if (direction === 'reset') {
        void resetBrowserPinchZoom(webview)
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
      feedbackBadgeRef.current?.flash(`${docPreviewZoomBadgePercent(next, direction)}%`)
    }
    const removeGuestListener = window.api.ui.onZoomBrowserPage(handleZoom)
    const removeLocalListener = addBrowserPageZoomEventListener(handleZoom)
    return () => {
      removeGuestListener()
      removeLocalListener()
    }
  }, [isActive, isActiveRef, previewId, webviewRef])

  return feedbackBadgeRef
}
