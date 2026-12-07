// @vitest-environment happy-dom
// What the viewer says under a video without hovering: why it is view-only, or that a small frame
// is sent at its shown size.
import { expect, it } from 'vitest'
import { translate } from '@/i18n/i18n'
import { nativeChatOpenInEditorLabel } from '../NativeChatMediaViewerFileActions'
import { nativeChatVideoElementClass } from '../NativeChatMediaViewerPicture'
import {
  nativeChatVideoCaptureFailedText,
  nativeChatVideoFrameIsSmall,
  nativeChatVideoNotice
} from './use-native-chat-video-notes'

const HD = { width: 1920, height: 1080 }

it('calls a frame small when it is shown well under the video’s own size', () => {
  // 600×400 window at 1×: the frame is about 300 px wide on screen.
  expect(nativeChatVideoFrameIsSmall(HD, 300 / 1920, 1)).toBe(true)
  // The same window on a 2× display reads 600 device pixels: still small.
  expect(nativeChatVideoFrameIsSmall(HD, 300 / 1920, 2)).toBe(true)
  // A large window shows it at 1200 px: sharp enough.
  expect(nativeChatVideoFrameIsSmall(HD, 1200 / 1920, 1)).toBe(false)
  // A video that is small itself, shown whole, loses nothing.
  expect(nativeChatVideoFrameIsSmall({ width: 480, height: 270 }, 1, 1)).toBe(false)
})

it('says a small frame is sent at the shown size while annotating, and not otherwise', () => {
  const small = { annotateReason: null, size: HD, shownScale: 300 / 1920, devicePixelRatio: 1 }
  expect(nativeChatVideoNotice(translate, { ...small, annotating: true })).toBe(
    'Widen the window for a sharper frame.'
  )
  expect(nativeChatVideoNotice(translate, { ...small, annotating: false })).toBeNull()
  expect(
    nativeChatVideoNotice(translate, { ...small, shownScale: 1200 / 1920, annotating: true })
  ).toBeNull()
})

it('shows why a video is view-only, in place of any other line', () => {
  expect(
    nativeChatVideoNotice(translate, {
      annotateReason: 'Notes need a video with a known length.',
      annotating: false,
      size: HD,
      shownScale: 1,
      devicePixelRatio: 1
    })
  ).toBe('Notes need a video with a known length.')
})

it('says a frame is being captured while one is, so a click that waits for it isn’t lost silently', () => {
  const shown = { annotateReason: null, size: HD, shownScale: 1, devicePixelRatio: 1 }
  expect(nativeChatVideoNotice(translate, { ...shown, annotating: true, capturing: true })).toBe(
    'Capturing this frame…'
  )
  expect(
    nativeChatVideoNotice(translate, { ...shown, annotating: true, capturing: false })
  ).toBeNull()
})

it('a full frame store says how to go on, not to try again, which can’t work', () => {
  const full = nativeChatVideoCaptureFailedText(translate, 'full')
  expect(full).not.toMatch(/try again/i)
  expect(full).toBe(
    'No room for another frame. Close to add these notes, then open the video again for more.'
  )
  expect(nativeChatVideoCaptureFailedText(translate, 'failed')).toBe(
    'Couldn’t capture this frame. Pin again to retry.'
  )
  expect(nativeChatVideoCaptureFailedText(translate, 'covered')).toBe(
    'Something is covering the frame. Move it away, then pin again.'
  )
})

it('Open in editor says it adds the notes once there are any', () => {
  expect(nativeChatOpenInEditorLabel(translate, 0)).toBe('Open in editor')
  expect(nativeChatOpenInEditorLabel(translate, 2)).toBe('Open in editor and add notes to message')
})

it('the video has square corners while a frame is read, so no backdrop shows in its corners', () => {
  expect(nativeChatVideoElementClass(true)).toContain('rounded-none')
  expect(nativeChatVideoElementClass(true)).not.toMatch(/rounded-md|shadow/)
  expect(nativeChatVideoElementClass(false)).toContain('rounded-md')
})
