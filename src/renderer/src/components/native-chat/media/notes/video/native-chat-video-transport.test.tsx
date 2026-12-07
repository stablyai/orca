// @vitest-environment happy-dom
// The playback bar: a scrub or key that comes back to a note's tick lands on that note's frame, so
// its marks show again and a new mark there joins it; keys move by steps a person can see.
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { groupNativeChatNotesByFrame, type NativeChatMediaNote } from '../native-chat-media-notes'
import { nativeChatSameVideoFrame, nativeChatVideoNoteTime } from './native-chat-video-frames'
import {
  NativeChatVideoTransport,
  nativeChatVideoKeySeek,
  nativeChatVideoSnapTolerance,
  nativeChatVideoTickLeft
} from './NativeChatVideoTransport'

afterEach(cleanup)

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
  const seek = vi.fn<(time: number) => void>()
  const togglePlay = vi.fn()
  const player = {
    time,
    duration,
    playing: false,
    speed: 1,
    hasLength: true,
    seeksWhole: true,
    seek,
    togglePlay,
    cycleSpeed: vi.fn()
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bar reads only the width.
  vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue({ width: trackPx } as DOMRect)
  return { slider, seek, togglePlay }
}

const note = (id: string, time: number): NativeChatMediaNote => ({
  id,
  number: 1,
  text: id,
  time,
  mark: { kind: 'pin', x: 0.5, y: 0.5 }
})

it('scrubbing back to a note’s tick lands on its frame, and a new mark there joins it', () => {
  // Paused at 1.2 with a note, the user scrubbed away; the slider steps don't return to 1.2 exactly.
  const { slider, seek } = transport({ time: 5, noteTimes: [1.2] })
  fireEvent.change(slider, { target: { value: '1.21' } })
  expect(seek).toHaveBeenLastCalledWith(1.2)
  // Marks show on the frame whose time the video is at: the note's own.
  const landed: number = seek.mock.lastCall![0]
  expect(nativeChatSameVideoFrame(landed, 1.2)).toBe(true)
  // A new mark takes the playhead's time, and so goes in the note's group, not one beside it.
  const groups = groupNativeChatNotesByFrame([
    note('first', 1.2),
    note('second', nativeChatVideoNoteTime(landed))
  ])
  expect(groups).toHaveLength(1)
  // Far from any tick, the scrub goes where it was dragged.
  fireEvent.change(slider, { target: { value: '3.5' } })
  expect(seek).toHaveBeenLastCalledWith(3.5)
})

it('lands on a tick within its reach on a wide slider', () => {
  // A minute on 400 px of travel: 6 px is just under a second.
  const { slider, seek } = transport({ noteTimes: [30], trackPx: 416 })
  fireEvent.change(slider, { target: { value: '30.8' } })
  expect(seek).toHaveBeenLastCalledWith(30)
  expect(nativeChatVideoSnapTolerance(60, 416)).toBeCloseTo(0.9)
  // Never less than about one frame, however long the slider.
  expect(nativeChatVideoSnapTolerance(10, 100_000)).toBeCloseTo(1 / 30)
})

it('moves by a second on arrow keys, a tenth with Shift, and plays or pauses on Space', () => {
  const { slider, seek, togglePlay } = transport({ time: 0.2, noteTimes: [1.2] })
  fireEvent.keyDown(slider, { key: 'ArrowRight' })
  expect(seek).toHaveBeenLastCalledWith(1.2)
  fireEvent.keyDown(slider, { key: ' ' })
  expect(togglePlay).toHaveBeenCalledTimes(1)
  expect(nativeChatVideoKeySeek('ArrowLeft', true, 2, 60)).toBeCloseTo(1.9)
  expect(nativeChatVideoKeySeek('PageUp', false, 55, 60)).toBe(60)
  expect(nativeChatVideoKeySeek('Home', false, 30, 60)).toBe(0)
  expect(nativeChatVideoKeySeek('a', false, 30, 60)).toBeNull()
})

it('refuses keys and scrubs while a note on this frame waits', () => {
  const { slider, seek, togglePlay } = transport({ time: 2, canMove: () => false })
  fireEvent.keyDown(slider, { key: 'ArrowRight' })
  fireEvent.keyDown(slider, { key: ' ' })
  fireEvent.change(slider, { target: { value: '9' } })
  expect(seek).not.toHaveBeenCalled()
  expect(togglePlay).not.toHaveBeenCalled()
})

it('says the position in words, and keeps the time label one width', () => {
  const { slider } = transport({ time: 61.25, duration: 125 })
  expect(slider.getAttribute('aria-valuetext')).toBe('1:01.2 of 2:05')
  // Tenths always: pausing or playing never changes the label's width.
  expect(screen.getByText('1:01.2 / 2:05')).toBeTruthy()
})

it('puts a tick where the thumb’s centre is at that time', () => {
  expect(nativeChatVideoTickLeft(0, 60)).toBe('calc(8px + (100% - 16px) * 0)')
  expect(nativeChatVideoTickLeft(30, 60)).toBe('calc(8px + (100% - 16px) * 0.5)')
  expect(nativeChatVideoTickLeft(90, 60)).toBe('calc(8px + (100% - 16px) * 1)')
})
