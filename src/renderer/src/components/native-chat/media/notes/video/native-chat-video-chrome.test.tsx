// @vitest-environment happy-dom
// The controls under a video never sit on its frame (a capture reads the screen there), its notice
// line stays put for screen readers, and keys handled by a control are not handled twice.
import { useRef } from 'react'
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { getPanZoomFitScale } from '../../../../../../../shared/document-preview/pan-zoom-view'
import { NativeChatMediaViewer } from '../NativeChatMediaViewer'
import {
  MEDIA_VIEWER_FIT_PADDING,
  MEDIA_VIEWER_VIDEO_INSETS
} from '../native-chat-media-viewer-insets'
import { handleNativeChatMediaDialogKey } from '../native-chat-media-viewport-keys'
import {
  NATIVE_CHAT_VIDEO_CAPTURING_NOTICE_DELAY_MS,
  useNativeChatDelayedFlag
} from './use-native-chat-video-notes'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

/** The controls under a video, measured from their classes: the dock's bottom margin (bottom-4),
 *  the dock (h-7 + p-1 + border), a gap (gap-1.5), the playback bar (h-7 + py-1 + border), a gap,
 *  and the notice line (h-6). */
const CONTROLS_PX = 16 + (28 + 8 + 2) + 6 + (28 + 8 + 2) + 6 + 24

/** How far the fitted frame's bottom edge is from the stage's: the frame is centred between the
 *  insets, inside the fit padding, as the viewer fits it. */
function frameGapBelow(
  video: { width: number; height: number },
  stage: { width: number; height: number }
) {
  const insets = MEDIA_VIEWER_VIDEO_INSETS
  const scale = getPanZoomFitScale(video, stage, MEDIA_VIEWER_FIT_PADDING, false, insets)
  const inner = stage.height - insets.top - insets.bottom
  return insets.bottom + (inner - video.height * scale) / 2
}

const LANDSCAPE = { width: 1920, height: 1080 }
const PORTRAIT = { width: 1080, height: 1920 }

it('fits the frame above the dock, playback bar and notice line, portrait or 16:9, small or large', () => {
  const stages = {
    // 600×400 while annotating: the slim notes panel (260 px) takes the right side.
    '600x400 annotating': { width: 340, height: 400 },
    '600x400 viewing': { width: 600, height: 400 },
    // 1280×800 while annotating: the notes panel (21.5rem) takes the right side.
    '1280x800 annotating': { width: 936, height: 800 },
    '1280x800 viewing': { width: 1280, height: 800 },
    // A very short window, where the fit padding shrinks to almost nothing.
    '600x200 viewing': { width: 600, height: 200 }
  }
  for (const [name, stage] of Object.entries(stages)) {
    for (const video of [LANDSCAPE, PORTRAIT]) {
      expect(
        frameGapBelow(video, stage),
        `${name}, ${video.width}x${video.height}`
      ).toBeGreaterThanOrEqual(CONTROLS_PX)
    }
  }
})

function VideoViewer(): React.JSX.Element {
  const opener = useRef<HTMLDivElement>(null)
  return (
    <div ref={opener}>
      <NativeChatMediaViewer
        open
        onOpenChange={() => {}}
        kind="video"
        src="blob:demo"
        title="demo.mp4"
        source={{ path: '/demo.mp4' }}
        opener={opener}
      />
    </div>
  )
}

it('keeps a video’s notice line mounted and one line high, empty while there is nothing to say', () => {
  render(<VideoViewer />)
  const line = screen.getByRole('status')
  expect(line.textContent).toBe('')
  // One line, whatever it says: long words are cut, never wrapped onto the frame.
  expect(line.className).toContain('h-6')
  expect(line.className).toContain('truncate')
})

it('says it is capturing only once a capture has run for a moment', () => {
  vi.useFakeTimers()
  const hook = renderHook(
    ({ on }) => useNativeChatDelayedFlag(on, NATIVE_CHAT_VIDEO_CAPTURING_NOTICE_DELAY_MS),
    {
      initialProps: { on: false }
    }
  )
  hook.rerender({ on: true })
  expect(hook.result.current).toBe(false)
  act(() => vi.advanceTimersByTime(NATIVE_CHAT_VIDEO_CAPTURING_NOTICE_DELAY_MS - 1))
  expect(hook.result.current).toBe(false)
  act(() => vi.advanceTimersByTime(1))
  expect(hook.result.current).toBe(true)
  // Over at once when the capture ends, and a quick one after it says nothing.
  hook.rerender({ on: false })
  expect(hook.result.current).toBe(false)
  hook.rerender({ on: true })
  act(() => vi.advanceTimersByTime(100))
  hook.rerender({ on: false })
  expect(hook.result.current).toBe(false)
})

it('Space a control inside already handled does not play or pause again', () => {
  const togglePlay = vi.fn()
  render(
    <div
      onKeyDown={(event) =>
        handleNativeChatMediaDialogKey(event, {
          editor: { undo: () => false, redo: () => false },
          annotating: false,
          canAnnotate: false,
          step: null,
          startAnnotating: () => {},
          finishAnnotating: () => {},
          togglePanel: () => {},
          togglePlay
        })
      }
    >
      <span data-testid="handled" tabIndex={0} onKeyDown={(event) => event.preventDefault()} />
      <span data-testid="plain" tabIndex={0} />
    </div>
  )
  fireEvent.keyDown(screen.getByTestId('handled'), { key: ' ' })
  expect(togglePlay).not.toHaveBeenCalled()
  fireEvent.keyDown(screen.getByTestId('plain'), { key: ' ' })
  expect(togglePlay).toHaveBeenCalledTimes(1)
})
