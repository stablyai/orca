// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { groupNativeChatNotesByFrame } from '../native-chat-media-notes'
import { nativeChatMediaBytesHeld } from '../native-chat-media-ledger'
import {
  NATIVE_CHAT_VIDEO_SNAPSHOTS_MAX_BYTES,
  NativeChatVideoSnapshots,
  nativeChatSameVideoFrame,
  nativeChatSnapVideoTime,
  nativeChatVideoCurrentFrameReady,
  nativeChatVideoHasCurrentFrame,
  nativeChatVideoHasLength,
  nativeChatVideoNoteTime,
  nativeChatVideoSeeksWhole
} from './native-chat-video-frames'

const snap = (time: number) => ({ time, png: new Blob(['png']), width: 4, height: 3 })
const sized = (time: number, bytes: number) => ({
  time,
  png: new Blob([new Uint8Array(bytes)]),
  width: 4,
  height: 3
})

// Every viewer made here gives its share of the window's ledger back after its test.
const made: NativeChatVideoSnapshots[] = []
function fresh(): NativeChatVideoSnapshots {
  const frames = new NativeChatVideoSnapshots()
  made.push(frames)
  return frames
}
afterEach(() => {
  made.splice(0).forEach((frames) => frames.leave())
})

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
    const frames = fresh()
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

  it('takes notes only on a video that can be moved to any time in it', () => {
    const ranges = (...spans: [number, number][]) => ({
      length: spans.length,
      start: (index: number) => spans[index]![0],
      end: (index: number) => spans[index]![1]
    })
    const video = (duration: number, seekable: ReturnType<typeof ranges>) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these two fields are read.
      ({ duration, seekable }) as unknown as Pick<HTMLVideoElement, 'duration' | 'seekable'>
    expect(nativeChatVideoSeeksWhole(video(12, ranges([0, 12])))).toBe(true)
    // A length, but no range reads: it only plays from the start.
    expect(nativeChatVideoSeeksWhole(video(12, ranges()))).toBe(false)
    expect(nativeChatVideoSeeksWhole(video(12, ranges([0, 3])))).toBe(false)
    // The whole length, but with a hole: a frame in it can't be reached.
    expect(nativeChatVideoSeeksWhole(video(12, ranges([0, 4], [6, 12])))).toBe(false)
    expect(nativeChatVideoSeeksWhole(video(12, ranges([0, 6], [6, 12])))).toBe(true)
    expect(nativeChatVideoSeeksWhole(video(Number.POSITIVE_INFINITY, ranges([0, 3])))).toBe(false)
  })

  it('lands a seek near a noted frame on it, and leaves one far from any alone', () => {
    expect(nativeChatSnapVideoTime(1.21, [1.2, 5])).toBe(1.2)
    expect(nativeChatSnapVideoTime(4.99, [1.2, 5])).toBe(5)
    expect(nativeChatSnapVideoTime(3, [1.2, 5])).toBe(3)
    // The nearer of two in reach.
    expect(nativeChatSnapVideoTime(2, [1.5, 2.2], 1)).toBe(2.2)
  })

  it('gives up waiting for a first frame that never decodes', async () => {
    const element = document.createElement('video')
    Object.defineProperty(element, 'readyState', { value: 1 })
    expect(nativeChatVideoHasCurrentFrame(element)).toBe(false)
    vi.useFakeTimers()
    try {
      const ready = nativeChatVideoCurrentFrameReady(element, 10)
      vi.advanceTimersByTime(10)
      await expect(ready).resolves.toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('NativeChatVideoSnapshots', () => {
  it('keeps every frame a note is on and the newest, and drops other unused ones', () => {
    const frames = fresh()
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
    const frames = fresh()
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
    const frames = fresh()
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
    const frames = fresh()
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
    const frames = fresh()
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
    expect(nativeChatMediaBytesHeld().frames).toBe(frames.bytes())
  })

  it('shares one budget across viewers, and a closed viewer gives its share back', () => {
    const quarter = NATIVE_CHAT_VIDEO_SNAPSHOTS_MAX_BYTES / 4
    const first = fresh()
    const used = [0, 1, 2]
    for (const time of used) {
      expect(first.add(sized(time, quarter), used)).toBe(true)
    }
    // A second viewer, inside a budget of its own, still can't take the window past the shared one.
    const second = fresh()
    expect(second.add(sized(0, quarter + 1), [0])).toBe(false)
    expect(second.size).toBe(0)
    expect(second.add(sized(0, quarter), [0])).toBe(true)
    expect(nativeChatMediaBytesHeld().frames).toBe(NATIVE_CHAT_VIDEO_SNAPSHOTS_MAX_BYTES)
    // Dropping a frame gives its bytes back at once (the newest, frame 2, stays as the spare).
    first.prune([0])
    expect(nativeChatMediaBytesHeld().frames).toBe(3 * quarter)
    // Closed while a hand-off still draws from its frames: they keep their share until it ends.
    const handOff = first.hold()
    first.leave()
    expect(nativeChatMediaBytesHeld().frames).toBe(3 * quarter)
    expect(first.find(0)).toBeDefined()
    handOff()
    expect(nativeChatMediaBytesHeld().frames).toBe(quarter)
    // And the frames themselves go with their share: nothing can read them now.
    expect(first.size).toBe(0)
    expect(second.add(sized(1, 2 * quarter), [0, 1])).toBe(true)
  })

  it('a viewer that goes without closing keeps its frames for the hand-off its going starts', async () => {
    const frames = fresh()
    expect(frames.add(sized(0, 10), [0])).toBe(true)
    // Unmounting: the frames' cleanup runs first, then the one that hands the notes off.
    frames.leave()
    const handOff = frames.hold()
    await Promise.resolve()
    expect(frames.find(0)).toBeDefined()
    expect(nativeChatMediaBytesHeld().frames).toBe(10)
    handOff()
    expect(frames.size).toBe(0)
    expect(nativeChatMediaBytesHeld().frames).toBe(0)
    // With no hand-off, they go a moment after the viewer does.
    const other = fresh()
    expect(other.add(sized(0, 10), [0])).toBe(true)
    other.leave()
    await Promise.resolve()
    expect(other.size).toBe(0)
    expect(nativeChatMediaBytesHeld().frames).toBe(0)
  })

  it('a viewer mounted again keeps its frames when a hand-off ends', () => {
    const frames = fresh()
    // A remount leaves, then enters again, with the viewer still open.
    frames.leave()
    frames.enter()
    expect(frames.add(sized(0, 10), [0])).toBe(true)
    const handOff = frames.hold()
    handOff()
    expect(frames.find(0)).toBeDefined()
    expect(nativeChatMediaBytesHeld().frames).toBe(10)
  })
})
