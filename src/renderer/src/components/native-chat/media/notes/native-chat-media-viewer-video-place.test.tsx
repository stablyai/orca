// @vitest-environment happy-dom
// The viewer's own part in placing a note on a video frame: the frame capture and the player are
// stood in for, so a capture can land whenever the test says.
import { useRef } from 'react'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { NativeChatNoteMark } from './native-chat-media-notes'

const video = vi.hoisted(
  (): { place: ((mark: NativeChatNoteMark, time: number) => void) | null } => ({ place: null })
)
vi.mock('./video/use-native-chat-video-notes', () => ({
  useNativeChatVideoNotes: (args: { place: (mark: NativeChatNoteMark, time: number) => void }) => {
    video.place = args.place
    return {
      player: { broken: false, pause: () => {} },
      annotateReason: null,
      notice: () => null,
      togglePlay: null,
      capturing: false,
      picture: {},
      loaded: {
        src: 'orca-media://clip.mp4',
        size: { width: 10, height: 10 },
        frame: async () => {
          throw new Error('not drawn here')
        }
      },
      noteTimes: [],
      canMove: () => true,
      placeOnFrame: () => {},
      onShownFrame: () => []
    }
  },
  useNativeChatVideoAnnotatingStill: (_annotating: boolean, panZoom: unknown) => ({
    panZoom,
    onWheelCapture: undefined,
    zoomLockedReason: null
  })
}))
vi.mock('./video/NativeChatVideoTransport', () => ({ NativeChatVideoTransport: () => null }))
vi.mock('./NativeChatMediaViewerPicture', () => ({ NativeChatMediaViewerPicture: () => null }))

import { NativeChatMediaViewer } from './NativeChatMediaViewer'

afterEach(cleanup)

function Viewer(): React.JSX.Element {
  const opener = useRef<HTMLDivElement>(null)
  return (
    <div ref={opener}>
      <NativeChatMediaViewer
        open
        onOpenChange={() => {}}
        kind="video"
        src="orca-media://clip.mp4"
        title="clip.mp4"
        source={{ path: '/clip.mp4' }}
        opener={opener}
        annotatable
      />
    </div>
  )
}

it('a frame capture that lands after Escape ended annotating places no note', async () => {
  render(<Viewer />)
  const dialog = await vi.waitFor(() => {
    const found = document.querySelector('[role="dialog"]')
    expect(found).not.toBeNull()
    return found!
  })
  fireEvent.keyDown(dialog, { key: 'c', code: 'KeyC' })
  // Annotating, with nothing written: Escape ends it while a capture is still running.
  expect(dialog.querySelector('[aria-label="Done"]')).not.toBeNull()
  act(() => {
    fireEvent.keyDown(dialog, { key: 'Escape' })
  })
  await vi.waitFor(() => expect(dialog.querySelector('[aria-label="Annotate"]')).not.toBeNull())
  // The capture lands now and offers its frame's note.
  act(() => video.place?.({ kind: 'pin', x: 0.5, y: 0.5 }, 1))
  // Annotating again shows no note the user never saw being started.
  act(() => {
    fireEvent.click(dialog.querySelector('[aria-label="Annotate"]')!)
  })
  await vi.waitFor(() => expect(dialog.querySelector('[aria-label="Done"]')).not.toBeNull())
  expect(dialog.querySelector('textarea')).toBeNull()
})

it('a frame capture that lands while annotating starts its note', async () => {
  render(<Viewer />)
  const dialog = await vi.waitFor(() => {
    const found = document.querySelector('[role="dialog"]')
    expect(found).not.toBeNull()
    return found!
  })
  fireEvent.keyDown(dialog, { key: 'c', code: 'KeyC' })
  act(() => video.place?.({ kind: 'pin', x: 0.5, y: 0.5 }, 1))
  await vi.waitFor(() => expect(dialog.querySelector('textarea')).not.toBeNull())
})
