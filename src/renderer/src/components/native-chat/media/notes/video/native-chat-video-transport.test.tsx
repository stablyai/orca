// @vitest-environment happy-dom
// Where the playback bar puts the video: a drag that comes back to a note's tick lands on that
// note's frame (so its marks show and a new mark joins it), and keys move exactly their step,
// never back onto a noted frame.
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { groupNativeChatNotesByFrame, type NativeChatMediaNote } from '../native-chat-media-notes'
import { nativeChatVideoNoteTime } from './native-chat-video-frames'
import { NativeChatVideoTransport } from './NativeChatVideoTransport'

afterEach(cleanup)

/** The bar over a video element whose time is what each test reads back. The bar is drawn once:
 *  like a real one between redraws, it still shows `time` after the video moved. */
function transport({
  time = 0,
  duration = 60,
  noteTimes = [],
  trackPx = 0,
  canMove = () => true
}: {
  time?: number
  duration?: number
  noteTimes?: number[]
  trackPx?: number
  canMove?: () => boolean
} = {}) {
  const video = { currentTime: time }
  const player = {
    videoRef: { current: video },
    time,
    duration,
    playing: false,
    speed: 1,
    hasLength: true,
    seeksWhole: true,
    seek: (to: number) => {
      video.currentTime = to
    },
    togglePlay: () => {},
    cycleSpeed: () => {}
  }
  render(
    <NativeChatVideoTransport
      video={{
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bar reads only these fields.
        player: player as never,
        noteTimes,
        canMove
      }}
    />
  )
  const slider = screen.getByRole('slider')
  slider.getBoundingClientRect = () => DOMRect.fromRect({ width: trackPx, height: 16 })
  return { slider, video }
}

const note = (id: string, time: number): NativeChatMediaNote => ({
  id,
  number: 1,
  text: id,
  time,
  mark: { kind: 'pin', x: 0.5, y: 0.5 }
})

it('a drag back to a note’s tick lands on its frame, and a new mark there joins it', () => {
  // Paused at 1.2 with a note, the user dragged away; the slider doesn't return to 1.2 exactly.
  const { slider, video } = transport({ time: 5, noteTimes: [1.2] })
  fireEvent.change(slider, { target: { value: '1.21' } })
  expect(video.currentTime).toBe(1.2)
  // A new mark takes the playhead's time, and so goes in the note's group, not one beside it.
  const groups = groupNativeChatNotesByFrame([
    note('first', 1.2),
    note('second', nativeChatVideoNoteTime(video.currentTime))
  ])
  expect(groups).toHaveLength(1)
  // Far from any tick, the drag goes where it was dragged.
  fireEvent.change(slider, { target: { value: '3.5' } })
  expect(video.currentTime).toBe(3.5)
})

it('a drag snaps to a tick from at most half a second, however long the video', () => {
  // Twenty minutes on 400 px of travel: a tick's 6 px reach would be 18 s.
  const { slider, video } = transport({ duration: 1200, noteTimes: [300], trackPx: 416 })
  fireEvent.change(slider, { target: { value: '300.4' } })
  expect(video.currentTime).toBe(300)
  fireEvent.change(slider, { target: { value: '300.8' } })
  expect(video.currentTime).toBe(300.8)
})

it('keys step off a noted frame and never snap back onto it', () => {
  // Twenty minutes, paused on a note at 5:00.
  const { slider, video } = transport({
    time: 300,
    duration: 1200,
    noteTimes: [300],
    trackPx: 416
  })
  fireEvent.keyDown(slider, { key: 'ArrowRight' })
  expect(video.currentTime).toBe(301)
  fireEvent.keyDown(slider, { key: 'ArrowLeft' })
  fireEvent.keyDown(slider, { key: 'PageUp' })
  expect(video.currentTime).toBe(310)
  fireEvent.keyDown(slider, { key: 'Home' })
  expect(video.currentTime).toBe(0)
  fireEvent.keyDown(slider, { key: 'ArrowRight', shiftKey: true })
  expect(video.currentTime).toBeCloseTo(0.1)
})

it('presses made before the bar redraws step on from the last one', () => {
  // The bar still shows 10 s; the video has already moved on with each press.
  const { slider, video } = transport({ time: 10 })
  fireEvent.keyDown(slider, { key: 'ArrowRight' })
  fireEvent.keyDown(slider, { key: 'ArrowRight' })
  fireEvent.keyDown(slider, { key: 'ArrowRight' })
  expect(video.currentTime).toBe(13)
})

it('stays on the frame while a note on it waits to be added', () => {
  const { slider, video } = transport({ time: 2, canMove: () => false })
  fireEvent.keyDown(slider, { key: 'ArrowRight' })
  fireEvent.change(slider, { target: { value: '9' } })
  expect(video.currentTime).toBe(2)
})
