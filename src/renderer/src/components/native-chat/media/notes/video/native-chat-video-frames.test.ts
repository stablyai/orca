import { describe, expect, it } from 'vitest'
import { groupNativeChatNotesByFrame } from '../native-chat-media-notes'
import {
  NATIVE_CHAT_VIDEO_SNAPSHOTS_MAX_BYTES,
  NativeChatVideoSnapshots,
  nativeChatSameVideoFrame,
  nativeChatVideoHasLength,
  nativeChatVideoNoteTime
} from './native-chat-video-frames'

const snap = (time: number) => ({ time, png: new Blob(['png']), width: 4, height: 3 })

describe('video note times', () => {
  it('keeps the playhead to the millisecond, which is the frame it names', () => {
    expect(nativeChatVideoNoteTime(2.123456)).toBe(2.123)
    expect(nativeChatSameVideoFrame(2, 2.0004)).toBe(true)
    // Neighbouring frames of a 60 fps video stay apart.
    expect(nativeChatSameVideoFrame(2, 2.017)).toBe(false)
    expect(nativeChatSameVideoFrame(undefined, 2)).toBe(false)
  })

  it('groups notes by the same frame identity a capture is found by', () => {
    const at = (id: string, time: number) => ({
      id,
      number: 1,
      text: id,
      time,
      mark: { kind: 'pin' as const, x: 0.5, y: 0.5 }
    })
    const groups = groupNativeChatNotesByFrame([at('a', 1.015), at('b', 1.03), at('c', 1.015)])
    expect(groups.map((group) => group.map((note) => note.id))).toEqual([['a', 'c'], ['b']])
    const frames = new NativeChatVideoSnapshots()
    frames.add(snap(1), [1])
    frames.add(snap(1.015), [1, 1.015])
    expect(frames.find(1.015)?.time).toBe(1.015)
    expect(frames.find(1.03)).toBeUndefined()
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
    frames.add(snap(3.0004), [1, 3])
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

  it('keeps a new capture when Undo and Redo already hold a message’s frames and more', () => {
    const frames = new NativeChatVideoSnapshots()
    // Nine frames that notes in the history are on, more than one message carries.
    const used = [0, 1, 2, 3, 4, 5, 6, 7, 8]
    for (const time of used) {
      frames.add(snap(time), used)
    }
    // The new capture is the one the next note goes on: added, and still held.
    expect(frames.add(snap(9), used)).toBe(true)
    expect(frames.find(9)).toBeDefined()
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

  it('keeps a used frame when a larger recapture of it is refused', () => {
    const frames = new NativeChatVideoSnapshots()
    const sized = (time: number, bytes: number) => ({
      time,
      png: new Blob([new Uint8Array(bytes)]),
      width: 4,
      height: 3
    })
    const quarter = NATIVE_CHAT_VIDEO_SNAPSHOTS_MAX_BYTES / 4
    const used = [0, 1, 2, 3]
    for (const time of used) {
      expect(frames.add(sized(time, quarter), used)).toBe(true)
    }
    const kept = frames.find(1)
    // A recapture of frame 1 that would go past the budget: refused, and the frame stays.
    expect(frames.add(sized(1, quarter + 1), used)).toBe(false)
    expect(frames.find(1)).toBe(kept)
    expect(frames.size).toBe(4)
  })
})
