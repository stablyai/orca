import {
  assembleMobileBrowserScreencastRequest,
  desiredPaneDeviceScaleFactor,
  shouldSizeDesktopBrowserToPane,
  type BrowserStreamLayout,
  type MobileBrowserScreencastRequest,
  type MobileBrowserViewMode
} from './browser-screencast-request-parameters'

// Native socket frames have no bridge per-message cap; request desired density. Web sibling budgets area to fit its cap.
export function buildMobileBrowserScreencastRequest(
  layout: BrowserStreamLayout | null,
  pixelRatio: number,
  viewMode: MobileBrowserViewMode = 'web',
  windowSize: BrowserStreamLayout | null = null
): MobileBrowserScreencastRequest | null {
  const sizeDesktopToPane = viewMode === 'web' && shouldSizeDesktopBrowserToPane(layout, windowSize)
  return assembleMobileBrowserScreencastRequest(
    layout,
    pixelRatio,
    viewMode,
    desiredPaneDeviceScaleFactor(pixelRatio, viewMode),
    { sizeDesktopToPane }
  )
}
