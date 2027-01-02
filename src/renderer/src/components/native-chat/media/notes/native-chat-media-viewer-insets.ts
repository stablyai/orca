import { WINDOW_CONTROLS_HEIGHT_PX } from '@/app-shell/chrome/app-window-chrome'
import type { PanZoomInsets } from '#shared/document-preview/pan-zoom-view'

/** The top bar (h-11), below the window controls on Windows and Linux. */
const MEDIA_VIEWER_TOP_INSET = 44 + WINDOW_CONTROLS_HEIGHT_PX

/** The edges of the viewer its floating controls cover: the top bar, and the dock at the bottom. */
export const MEDIA_VIEWER_PAN_INSETS: PanZoomInsets = {
  top: MEDIA_VIEWER_TOP_INSET,
  right: 0,
  bottom: 64,
  left: 0
}

/** The controls stacked under a video, from the bottom edge up, in px: the dock's margin, the dock
 *  (h-7 buttons, p-1, border), a gap, the playback bar (h-7 buttons, py-1, border), a gap, and
 *  the one-line notice row (h-6). The frame is fitted above all of them, so none is ever over the
 *  picture a capture reads. */
const MEDIA_VIEWER_VIDEO_CHROME_BOTTOM = 16 + 38 + 6 + 38 + 6 + 24

/** A video also clears its playback bar and notice row, which sit above the dock. */
const MEDIA_VIEWER_VIDEO_INSETS: PanZoomInsets = {
  top: MEDIA_VIEWER_TOP_INSET,
  right: 0,
  bottom: MEDIA_VIEWER_VIDEO_CHROME_BOTTOM,
  left: 0
}

/** Margin kept around a fitted picture, inside the insets. */
export const MEDIA_VIEWER_FIT_PADDING = 20

/** How the viewer fits an image or a video: its padding, and the edges its controls cover. */
export function nativeChatMediaViewerFit(isVideo: boolean): {
  fitPadding: number
  insets: PanZoomInsets
} {
  return {
    fitPadding: MEDIA_VIEWER_FIT_PADDING,
    insets: isVideo ? MEDIA_VIEWER_VIDEO_INSETS : MEDIA_VIEWER_PAN_INSETS
  }
}
