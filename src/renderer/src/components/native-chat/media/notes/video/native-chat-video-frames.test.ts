import { describe, expect, it } from 'vitest'
import {
  NATIVE_CHAT_VIDEO_SNAPSHOTS_MAX_BYTES,
  NativeChatVideoSnapshots,
  nativeChatSameVideoFrame,
  nativeChatVideoHasLength,
  nativeChatVideoNoteTime
} from './native-chat-video-frames'

const snap = (time: number) => ({ time, png: new Blob(['png']), width: 4, height: 3 })

describe('video note times', () => {
  it('keeps the playhead to the millisecond and treats a few hundredths apart as one frame', () => {
    expect(nativeChatVideoNoteTime(2.123456)).toBe(2.123)
    expect(nativeChatSameVideoFrame(2, 2.015)).toBe(true)
    expect(nativeChatSameVideoFrame(2, 2.05)).toBe(false)
    expect(nativeChatSameVideoFrame(undefined, 2)).toBe(false)
  })

  it('takes notes only on a video whose length is known', () => {
    expect(nativeChatVideoHasLength({ duration: 12 })).toBe(true)
    expect(nativeChatVideoHasLength({ duration: Number.POSITIVE_INFINITY })).toBe(false)
    expect(nativeChatVideoHasLength({ duration: Number.NaN })).toBe(false)
  })
})

describe('NativeChatVideoSnapshots', () => {
  it('keeps every frame a note is on and the newest, and drops other unused ones', () => {
    const frames = new NativeChatVideoSnapshots()
    frames.add(snap(1), [])
    frames.add(snap(2), [1])
    // Frame 3 is captured but 2 has no note: 2 goes, 1 (used) and 3 (newest) stay.
    frames.add(snap(3), [1])
    expect(frames.find(1)).toBeDefined()
    expect(frames.find(2)).toBeUndefined()
    expect(frames.find(3)).toBeDefined()
    // Recapturing a frame replaces it rather than adding a second.
    frames.add(snap(3.01), [1, 3])
    expect(frames.size).toBe(2)
  })

  it('never holds more than a message’s frames plus the newest', () => {
    const frames = new NativeChatVideoSnapshots()
    // Eight noted frames (the editor's limit), then more captures that no note takes.
    const used = [0, 1, 2, 3, 4, 5, 6, 7]
    for (let time = 0; time < 12; time += 1) {
      frames.add(snap(time), used)
    }
    expect(frames.size).toBe(9)
    expect(frames.find(11)).toBeDefined()
    expect(used.every((time) => frames.find(time))).toBe(true)
  })

  it('never drops a frame a note is on, and refuses a capture past the byte budget', () => {
    const frames = new NativeChatVideoSnapshots()
    const big = (time: number) => ({
      time,
      png: new Blob([new Uint8Array(NATIVE_CHAT_VIDEO_SNAPSHOTS_MAX_BYTES / 4)]),
      width: 4,
      height: 3
    })
    const used = [0, 1, 2, 3]
    for (const time of used) {
      expect(frames.add(big(time), used)).toBe(true)
    }
    // A fifth frame would go past the budget: refused, and every used frame is still there.
    expect(frames.add(big(4), used)).toBe(false)
    expect(used.every((time) => frames.find(time))).toBe(true)
    expect(frames.find(4)).toBeUndefined()
    expect(frames.bytes()).toBeLessThanOrEqual(NATIVE_CHAT_VIDEO_SNAPSHOTS_MAX_BYTES)
  })
})
