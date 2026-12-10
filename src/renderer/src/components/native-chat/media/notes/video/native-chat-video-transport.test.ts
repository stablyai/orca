// Where the playback bar puts the video: a drag that comes back to a note's tick lands on that
// note's frame (so a new mark joins it), and keys move exactly their step, never back onto one.
import { expect, it } from 'vitest'
import { groupNativeChatNotesByFrame, type NativeChatMediaNote } from '../native-chat-media-notes'
import { nativeChatVideoNoteTime } from './native-chat-video-frames'
import { nativeChatVideoDragTarget, nativeChatVideoKeyTarget } from './native-chat-video-seek'

const note = (id: string, time: number): NativeChatMediaNote => ({
  id,
  number: 1,
  text: id,
  time,
  mark: { kind: 'pin', x: 0.5, y: 0.5 }
})

const key = (name: string, videoTime: number, shift = false, duration = 1200): number | null =>
  nativeChatVideoKeyTarget({ key: name, shift, videoTime, shownTime: videoTime, duration })

it('a drag back to a note’s tick lands on its frame, and a new mark there joins it', () => {
  // The slider doesn't return to 1.2 exactly.
  const at = nativeChatVideoDragTarget(1.21, [1.2], 60, 0)
  expect(at).toBe(1.2)
  // A new mark takes the playhead's time, and so goes in the note's group, not one beside it.
  expect(
    groupNativeChatNotesByFrame([note('first', 1.2), note('second', nativeChatVideoNoteTime(at))])
  ).toHaveLength(1)
  // Far from any tick, the drag goes where it was dragged.
  expect(nativeChatVideoDragTarget(3.5, [1.2], 60, 0)).toBe(3.5)
})

it('a drag snaps to a tick from at most half a second, however long the video', () => {
  // Twenty minutes on 400 px of travel: a tick's 6 px reach would be 18 s.
  expect(nativeChatVideoDragTarget(300.4, [300], 1200, 416)).toBe(300)
  expect(nativeChatVideoDragTarget(300.8, [300], 1200, 416)).toBe(300.8)
})

it('keys step off a noted frame by exactly their step, and Home and End reach the ends', () => {
  // Twenty minutes, paused on a note at 5:00.
  expect(key('ArrowRight', 300)).toBe(301)
  expect(key('ArrowLeft', 300)).toBe(299)
  expect(key('PageUp', 300)).toBe(310)
  expect(key('ArrowRight', 300, true)).toBeCloseTo(300.1)
  expect(key('Home', 300)).toBe(0)
  expect(key('End', 300)).toBe(1200)
  expect(key('ArrowLeft', 0.5)).toBe(0)
  expect(key('a', 300)).toBeNull()
})

it('a key pressed again before the bar redraws steps on from the last step', () => {
  // The bar still shows 10 s; the video has already moved on to 12.
  expect(
    nativeChatVideoKeyTarget({
      key: 'ArrowRight',
      shift: false,
      videoTime: 12,
      shownTime: 10,
      duration: 60
    })
  ).toBe(13)
  // With no video element yet, from the time shown.
  expect(
    nativeChatVideoKeyTarget({
      key: 'ArrowRight',
      shift: false,
      videoTime: undefined,
      shownTime: 10,
      duration: 60
    })
  ).toBe(11)
})
