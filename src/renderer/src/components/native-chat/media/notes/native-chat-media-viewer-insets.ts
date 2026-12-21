import type { PanZoomInsets } from '../../../../../../shared/document-preview/pan-zoom-view'

/** The edges of the viewer its floating controls cover: the top bar, and the dock at the bottom. */
export const MEDIA_VIEWER_PAN_INSETS: PanZoomInsets = { top: 44, right: 0, bottom: 64, left: 0 }

/** The controls stacked under a video, from the bottom edge up, in px: the dock's margin, the dock
 *  (h-7 buttons, p-1, border), a gap, the playback bar (h-7 buttons, py-1, border), a gap, and
 *  the one-line notice row (h-6). The frame is fitted above all of them, so none is ever over the
 *  picture a capture reads. */
export const MEDIA_VIEWER_VIDEO_CHROME_BOTTOM = 16 + 38 + 6 + 38 + 6 + 24

/** A video also clears its playback bar and notice row, which sit above the dock. */
export const MEDIA_VIEWER_VIDEO_INSETS: PanZoomInsets = {
  top: 44,
  right: 0,
  bottom: MEDIA_VIEWER_VIDEO_CHROME_BOTTOM,
  left: 0
}

/** Margin kept around a fitted picture, inside the insets. */
export const MEDIA_VIEWER_FIT_PADDING = 20

/** Wide notes panel geometry (w-80, 16px gap to the fitted picture, 12px fallback edge margin). */
export const MEDIA_VIEWER_NOTES_GAP = 16
export const MEDIA_VIEWER_NOTES_EDGE_MARGIN = 12
export const MEDIA_VIEWER_NOTES_MIN_TOP = MEDIA_VIEWER_PAN_INSETS.top + 8
export const MEDIA_VIEWER_NOTES_BOTTOM_CLEARANCE = MEDIA_VIEWER_PAN_INSETS.bottom + 8
export const MEDIA_VIEWER_VIDEO_TRANSPORT_MAX_WIDTH = 512
export const MEDIA_VIEWER_DOCK_HORIZONTAL_MARGIN = 24

export type NativeChatMediaNotesPosition = { left: number; top: number }

/** Places the wide notes panel beside a fitted picture (and clear of the centered dock/playback bar);
 *  returns null when there is no room so it falls back to the window's right edge. */
export function nativeChatMediaNotesBesidePosition({
  stageWidth,
  pictureRight,
  pictureTop,
  controlsRight = 0
}: {
  stageWidth: number
  pictureRight: number
  pictureTop: number
  controlsRight?: number
}): NativeChatMediaNotesPosition | null {
  const contentRight = Math.max(pictureRight, controlsRight)
  if (stageWidth <= 0 || contentRight > stageWidth - MEDIA_VIEWER_NOTES_EDGE_MARGIN) {
    return null
  }
  return {
    left: contentRight + MEDIA_VIEWER_NOTES_GAP,
    top: Math.max(MEDIA_VIEWER_NOTES_MIN_TOP, pictureTop)
  }
}

export function nativeChatMediaViewerNotesPosition(
  wide: boolean,
  panZoom: {
    isFitted: boolean
    scale: number
    offset: { x: number; y: number } | null
    viewport: { width: number; height: number } | null
  },
  contentSize: { width: number; height: number } | null,
  dockWidth = 0,
  hasTransport = false
): NativeChatMediaNotesPosition | null {
  if (!wide || !panZoom.isFitted || !contentSize || !panZoom.offset || !panZoom.viewport) {
    return null
  }
  const stageWidth = panZoom.viewport.width
  const transportWidth = hasTransport
    ? Math.min(
        MEDIA_VIEWER_VIDEO_TRANSPORT_MAX_WIDTH,
        Math.max(0, stageWidth - MEDIA_VIEWER_DOCK_HORIZONTAL_MARGIN)
      )
    : 0
  const controlsWidth = Math.max(dockWidth, transportWidth)
  const controlsRight = controlsWidth > 0 ? stageWidth / 2 + controlsWidth / 2 : 0
  return nativeChatMediaNotesBesidePosition({
    stageWidth,
    pictureRight: panZoom.offset.x + contentSize.width * panZoom.scale,
    pictureTop: panZoom.offset.y,
    controlsRight
  })
}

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
