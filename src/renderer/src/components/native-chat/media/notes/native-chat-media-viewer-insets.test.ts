import { describe, expect, it } from 'vitest'
import {
  getFittedPanZoomView,
  getPanZoomFitScale,
  getPanZoomViewOffset,
  containPanZoomView
} from '../../../../../../shared/document-preview/pan-zoom-view'
import {
  MEDIA_VIEWER_NOTES_GAP,
  MEDIA_VIEWER_NOTES_MIN_TOP,
  nativeChatMediaNotesBesidePosition,
  nativeChatMediaViewerFit,
  nativeChatMediaViewerNotesPosition
} from './native-chat-media-viewer-insets'

const PANEL_WIDTH = 320
const STAGE_RESERVE = PANEL_WIDTH + MEDIA_VIEWER_NOTES_GAP

function fittedImageRect(
  windowWidth: number,
  windowHeight: number,
  imageWidth: number,
  imageHeight: number
) {
  const viewport = { width: windowWidth - STAGE_RESERVE, height: windowHeight }
  const content = { width: imageWidth, height: imageHeight }
  const { fitPadding, insets } = nativeChatMediaViewerFit(false)
  const fitScale = getPanZoomFitScale(content, viewport, fitPadding, false, insets)
  const view = containPanZoomView(getFittedPanZoomView(content), {
    content,
    viewport,
    fitScale,
    insets
  })
  const offset = getPanZoomViewOffset(view, viewport, fitScale)
  return {
    stageWidth: viewport.width,
    left: offset.x,
    right: offset.x + imageWidth * fitScale,
    top: offset.y
  }
}

describe('nativeChatMediaNotesBesidePosition', () => {
  it('centers the fitted image and panel together with a 16px gap and aligned tops', () => {
    for (const [windowW, windowH, imgW, imgH] of [
      [750, 570, 215, 202],
      [750, 570, 2400, 2250],
      [1440, 900, 2400, 2250],
      [2560, 1440, 2400, 2250]
    ]) {
      const rect = fittedImageRect(windowW, windowH, imgW, imgH)
      const pos = nativeChatMediaNotesBesidePosition({
        stageWidth: rect.stageWidth,
        pictureRight: rect.right,
        pictureTop: rect.top
      })
      expect(pos).not.toBeNull()
      expect(pos!.left - rect.right).toBeCloseTo(MEDIA_VIEWER_NOTES_GAP, 5)
      expect(pos!.top).toBeCloseTo(rect.top, 5)
      // Left margin of the image equals right margin of the panel to the window edge.
      expect(windowW - (pos!.left + PANEL_WIDTH)).toBeCloseTo(rect.left, 5)
    }
  })

  it('clamps panel top to 52px when the image top is above the top bar clearance', () => {
    const pos = nativeChatMediaNotesBesidePosition({
      stageWidth: 500,
      pictureRight: 300,
      pictureTop: 40
    })
    expect(pos).toEqual({ left: 316, top: MEDIA_VIEWER_NOTES_MIN_TOP })
  })

  it('returns null when there is no room beside the picture or the stage is unmeasured', () => {
    expect(
      nativeChatMediaNotesBesidePosition({ stageWidth: 400, pictureRight: 390, pictureTop: 80 })
    ).toBeNull()
    expect(
      nativeChatMediaNotesBesidePosition({ stageWidth: 0, pictureRight: 0, pictureTop: 80 })
    ).toBeNull()
  })

  it('clears a wider centered dock or video playback bar by 16px and falls back when no room remains', () => {
    // 215x202 at 750x570 (stageWidth=414, pictureRight=314.5) with 340px dock (dockRight=377).
    const withStepDock = nativeChatMediaViewerNotesPosition(
      true,
      {
        isFitted: true,
        scale: 1,
        offset: { x: 99.5, y: 174 },
        viewport: { width: 414, height: 570 }
      },
      { width: 215, height: 202 },
      340,
      false
    )
    expect(withStepDock).toEqual({ left: 393, top: 174 })

    // Dock so wide (396px -> dockRight=405 > 414-12) that clearing it no longer fits -> right-edge fallback.
    const dockTooWide = nativeChatMediaViewerNotesPosition(
      true,
      {
        isFitted: true,
        scale: 1,
        offset: { x: 99.5, y: 174 },
        viewport: { width: 414, height: 570 }
      },
      { width: 215, height: 202 },
      396,
      false
    )
    expect(dockTooWide).toBeNull()

    // Portrait video at 1440x900 (stageWidth=1104, playback bar=512px -> barRight=808) clears bar by 16px.
    const portraitVideo = nativeChatMediaViewerNotesPosition(
      true,
      {
        isFitted: true,
        scale: 0.8,
        offset: { x: 396, y: 64 },
        viewport: { width: 1104, height: 900 }
      },
      { width: 390, height: 844 },
      240,
      true
    )
    expect(portraitVideo).toEqual({ left: 824, top: 64 })
  })
})
