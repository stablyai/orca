// @vitest-environment happy-dom
import { fireEvent, render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { PanZoomViewport } from '@/components/editor/viewer-viewport/use-pan-zoom-viewport'
import { NativeChatMediaViewerDock } from './NativeChatMediaViewerChrome'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dock reads only these fields.
const PAN_ZOOM = {
  scale: 1,
  zoom: 1,
  isFitted: true,
  canZoomIn: true,
  fit: () => {},
  zoomBy: () => {},
  showActualSize: () => {}
} as unknown as PanZoomViewport

function dock(video: boolean, onFreezeTop: (top: number | null) => void) {
  return render(
    <NativeChatMediaViewerDock
      downloadName="clip"
      src="orca-media://clip"
      panZoom={PAN_ZOOM}
      annotating={false}
      canAnnotate
      panelHidden={false}
      noteCount={0}
      step={null}
      annotateReason={null}
      annotateHidden={false}
      pictureBottom={video ? null : 200}
      onFreezeTop={onFreezeTop}
      onAnnotate={() => {}}
      onShowNotes={() => {}}
      {...(video ? { notice: null, transport: <div /> } : {})}
    />
  )
}

it('a video’s dock stays at the bottom when the pointer uses it, an image’s holds still', () => {
  const videoFreeze = vi.fn()
  const videoDock = dock(true, videoFreeze)
  fireEvent.pointerDown(videoDock.getByRole('group'), { pointerType: 'touch' })
  // Held, its taller stack would sit over the notes sheet once that shrinks the stage.
  expect(videoFreeze).not.toHaveBeenCalled()
  videoDock.unmount()

  const imageFreeze = vi.fn()
  const imageDock = dock(false, imageFreeze)
  fireEvent.pointerDown(imageDock.getByRole('group'), { pointerType: 'touch' })
  expect(imageFreeze).toHaveBeenCalledTimes(1)
})
