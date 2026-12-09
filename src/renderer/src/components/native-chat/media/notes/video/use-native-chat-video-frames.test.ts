// @vitest-environment happy-dom
// Each note is drawn on the picture that was on screen, decoded and uncovered, labelled with that
// picture's own time. The element here presents pictures the way Chrome does: a move to another
// time presents the picture there (the frame whose span covers it, the next frame across a gap,
// the last frame past the end of a file cut short); a move to the very same time, or from past
// such an end to past it again, presents nothing. A capture's bytes say which picture was on
// screen (in milliseconds), so each test checks the picture a note would be drawn on.
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  nativeChatNotesImageName,
  nativeChatNoteTimeDigits,
  type NativeChatMediaNote
} from '../native-chat-media-notes'
import { nativeChatVideoPictures } from './native-chat-video-picture'
import { useNativeChatVideoPlayer } from './use-native-chat-video-player'
import {
  useNativeChatVideoFrames,
  type NativeChatVideoCapture
} from './use-native-chat-video-frames'

/** Which picture a move to `time` shows, by its media time. */
type Pictures = (time: number) => number

/** A constant frame rate: the frame whose span covers the time. */
const everyFrameAt =
  (fps: number): Pictures =>
  (time) =>
    Math.floor(time * fps + 1e-6) / fps

let onScreen = 0
let reads = 0
/** A change a test makes while the screen is being read. */
let duringRead: (() => unknown) | null = null
// A read of the screen. Its length gives the picture's time in milliseconds (plus one), and its
// first byte which read it was.
async function captureFrame(_rect: unknown) {
  reads += 1
  const png = new Uint8Array(Math.round(onScreen * 1000) + 1)
  png[0] = reads
  const change = duringRead
  duringRead = null
  await change?.()
  return { png, width: 960, height: 540 }
}
const closed = (): void => {}

beforeEach(() => {
  onScreen = 0
  reads = 0
  duringRead = null
  Object.assign(window, { api: { nativeChat: { captureFrame } } })
  // A drawn frame's width is its PNG's length and its height the read it came from.
  vi.stubGlobal('createImageBitmap', async (png: Blob) => ({
    width: png.size,
    height: new Uint8Array(await png.arrayBuffer())[0] ?? 0,
    close: closed
  }))
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callback(0)
    return 0
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

function setup({
  keepTimes = [],
  pictureAt = everyFrameAt(30),
  lastPicture = Number.POSITIVE_INFINITY,
  presents = true,
  canAsk = true
}: {
  keepTimes?: readonly number[]
  pictureAt?: Pictures
  /** The last picture of a file cut short. A move from past its span to past it again presents
   *  nothing: the picture on screen stays the same. */
  lastPicture?: number
  /** False: the element never says which picture it presented. */
  presents?: boolean
  /** False: the element has no way to say which picture it shows. */
  canAsk?: boolean
} = {}) {
  const video = document.createElement('video')
  Object.defineProperty(video, 'duration', { value: 20 })
  let paused = true
  Object.defineProperty(video, 'paused', { get: () => paused })
  let ended = false
  Object.defineProperty(video, 'ended', { get: () => ended })
  video.play = async () => {
    paused = false
    ended = false
  }
  // HAVE_ENOUGH_DATA: decoded and playable.
  let readyState = 4
  Object.defineProperty(video, 'readyState', { get: () => readyState })
  let currentSrc = 'orca-media://grant/demo.mp4'
  Object.defineProperty(video, 'currentSrc', { get: () => currentSrc })
  const waiting = new Map<number, VideoFrameRequestCallback>()
  let handles = 0
  if (!canAsk) {
    Object.defineProperty(video, 'requestVideoFrameCallback', { value: undefined })
  } else {
    video.requestVideoFrameCallback = (callback) => {
      handles += 1
      waiting.set(handles, callback)
      return handles
    }
    video.cancelVideoFrameCallback = (handle) => void waiting.delete(handle)
  }
  /** Delivers the callbacks waiting for a picture presented at `presentationTime`. */
  const deliver = (mediaTime: number, presentationTime: number): void => {
    const callbacks = [...waiting.values()]
    waiting.clear()
    for (const callback of callbacks) {
      callback(0, {
        mediaTime,
        presentationTime,
        expectedDisplayTime: 0,
        width: 960,
        height: 540,
        presentedFrames: 1
      })
    }
  }
  const present = (mediaTime: number): void => {
    onScreen = mediaTime
    deliver(mediaTime, performance.now())
  }
  let time = 0
  let seeking = false
  let holding = false
  let lateSeekingEvent = false
  let earlyPicture = false
  let from = 0
  Object.defineProperty(video, 'seeking', { get: () => seeking })
  const finishSeek = (): void => {
    const end = lastPicture + 1 / 30
    const stuck = from >= end && time >= end
    const presentSeek = (): void => {
      if (presents && time !== from && !stuck) {
        present(Math.min(pictureAt(time), lastPicture))
      }
    }
    if (earlyPicture) {
      presentSeek()
    }
    seeking = false
    video.dispatchEvent(new Event('seeked'))
    if (!earlyPicture) {
      presentSeek()
    }
  }
  Object.defineProperty(video, 'currentTime', {
    get: () => time,
    set: (to: number) => {
      from = seeking ? from : time
      time = to
      seeking = true
      if (lateSeekingEvent) {
        finishSeek()
        video.dispatchEvent(new Event('seeking'))
        return
      }
      video.dispatchEvent(new Event('seeking'))
      if (!holding) {
        finishSeek()
      }
    }
  })
  const picture = document.createElement('div')
  const layer = document.createElement('div')
  picture.append(video, layer)
  document.body.append(picture)
  layer.getBoundingClientRect = () =>
    DOMRect.fromRect({ x: 10.4, y: 20.6, width: 640, height: 360 })
  // Nothing covers the picture unless a test says so.
  let onTop: Element = layer
  Object.defineProperty(document, 'elementFromPoint', {
    configurable: true,
    value: () => onTop
  })
  // Followed from its first picture, as the player does.
  nativeChatVideoPictures(video)
  const hook = renderHook(
    ({ keep }: { keep: readonly number[] }) =>
      useNativeChatVideoFrames({
        video: { current: video },
        layer: { current: layer },
        keepTimes: keep
      }),
    { initialProps: { keep: keepTimes } }
  )
  return {
    video,
    hook,
    play: () => (paused = false),
    /** Plays on to `to`, presenting the picture there as playback does, with no seek. */
    playTo: (to: number) => {
      paused = false
      time = to
      present(pictureAt(to))
    },
    /** Pauses at `at` (the playhead by default), presenting no picture. */
    pause: (at = time) => {
      time = at
      paused = true
      video.dispatchEvent(new Event('pause'))
    },
    /** Plays on to the end, presenting its last picture there, and stops: ended and paused. */
    playToEnd: () => {
      paused = false
      time = 20
      present(Math.min(pictureAt(20), lastPicture))
      paused = true
      ended = true
      video.dispatchEvent(new Event('pause'))
    },
    /** The callback for a picture presented at `presentedAt` comes only now. */
    presentLate: (mediaTime: number, presentedAt: number) => deliver(mediaTime, presentedAt),
    /** The same URL loads again from the start. Its first picture, at `first`, is presented
     *  before the load's `emptied` event arrives, which was made when the load began. */
    reloadFast: (first: number) => {
      const emptied = new Event('emptied')
      time = 0
      present(first)
      video.dispatchEvent(emptied)
    },
    /** A seek's `seeking` event comes after the picture it ends on. */
    seekingEventLate: () => (lateSeekingEvent = true),
    /** A seek's picture is presented before its `seeked` event, while `seeking` is still true. */
    pictureBeforeSeeked: () => (earlyPicture = true),
    /** Seeks stay under way until `finishSeek`. */
    holdSeeks: () => (holding = true),
    finishSeek: () => {
      holding = false
      finishSeek()
    },
    decode: (state: number) => (readyState = state),
    swapSource: (src: string) => (currentSrc = src),
    cover: (element: Element) => (onTop = element),
    layer,
    picture
  }
}

type Hook = ReturnType<typeof setup>['hook']

const held = (time: number): NativeChatVideoCapture => ({ result: 'held', time })

/** The picture, by its time, that the frame held at `time` was read from. */
const drawnFrom = async (hook: Hook, time: number): Promise<number> =>
  ((await hook.result.current.frame(time)).width - 1) / 1000

/** Which read of the screen, counted from one, the frame held at `time` came from. */
const readOf = async (hook: Hook, time: number): Promise<number> =>
  (await hook.result.current.frame(time)).height

/** Captures at the playhead, as a mark on the frame shown does. */
async function captureAt(hook: Hook, video: HTMLVideoElement): Promise<NativeChatVideoCapture> {
  let capture!: NativeChatVideoCapture
  await act(async () => {
    capture = await hook.result.current.ensure(video.currentTime)
  })
  return capture
}

it('labels a frame with the time of the picture shown, moving the playhead to it', async () => {
  const { video, hook } = setup({ keepTimes: [1, 1.034] })
  // Between two frames of a 30 fps video: the picture shown is the one at 1 s.
  video.currentTime = 1.02
  expect(await captureAt(hook, video)).toEqual(held(1))
  expect(video.currentTime).toBe(1)
  expect(await drawnFrom(hook, 1)).toBe(1)
  // Asking again for the frame held keeps the first capture.
  expect(await captureAt(hook, video)).toEqual(held(1))
  expect(await readOf(hook, 1)).toBe(1)
  // The next frame, at 1.0333 s, is labelled a millisecond on, which shows it again.
  video.currentTime = 1.05
  expect(await captureAt(hook, video)).toEqual(held(1.034))
  expect(await drawnFrom(hook, 1.034)).toBe(1.033)
  // Two frames never read the same, in the notes text or in their images' names.
  const notes: NativeChatMediaNote[] = [1, 1.034].map((at, index) => ({
    id: String(index),
    number: index + 1,
    text: 'note',
    time: at,
    mark: { kind: 'pin' as const, x: 0.5, y: 0.5 }
  }))
  const digits = nativeChatNoteTimeDigits(notes)
  expect(nativeChatNotesImageName('demo.mp4', 1, digits)).not.toBe(
    nativeChatNotesImageName('demo.mp4', 1.034, digits)
  )
})

it('captures every frame of a 2 fps or a 1 fps video at its own time, refusing none', async () => {
  for (const fps of [2, 1]) {
    const { video, hook } = setup({ pictureAt: everyFrameAt(fps), keepTimes: [0, 0.5, 1, 2, 3] })
    const labels: number[] = []
    for (const at of [0.3, 0.7, 1.2, 2.9, 3.99]) {
      video.currentTime = at
      const capture = await captureAt(hook, video)
      expect(capture.result).toBe('held')
      const time = capture.result === 'held' ? capture.time : Number.NaN
      expect(time).toBe(Math.floor(at * fps) / fps)
      expect(await drawnFrom(hook, time)).toBe(time)
      labels.push(time)
    }
    expect(labels).toEqual(fps === 2 ? [0, 0.5, 1, 2.5, 3.5] : [0, 0, 1, 2, 3])
    hook.unmount()
  }
})

it('in a gap of a variable-rate file, captures the next frame at its own time', async () => {
  // Frames up to 4.967 s, then none until 15 s: a move into the gap shows the frame at 15 s.
  const pictureAt: Pictures = (time) =>
    time <= 4.967 ? everyFrameAt(30)(time) : time < 15 ? 15 : everyFrameAt(30)(time)
  const { video, hook } = setup({ pictureAt, keepTimes: [15] })
  video.currentTime = 8
  expect(await captureAt(hook, video)).toEqual(held(15))
  expect(video.currentTime).toBe(15)
  expect(await drawnFrom(hook, 15)).toBe(15)
  // A note on it stays on that frame and its label when the video is moved into the gap again.
  video.currentTime = 10
  expect(await captureAt(hook, video)).toEqual(held(15))
  expect(await drawnFrom(hook, 15)).toBe(15)
  await expect(hook.result.current.frame(10)).rejects.toThrow('not held')
})

it('past the end of a file cut short, captures its last picture at that picture’s time', async () => {
  // Says 20 s; its pictures end at 8.8667 s, which the element keeps showing past it.
  const { video, hook } = setup({ lastPicture: 266 / 30, keepTimes: [8.867] })
  video.currentTime = 15
  expect(await captureAt(hook, video)).toEqual(held(8.867))
  expect(video.currentTime).toBe(8.867)
  expect(await drawnFrom(hook, 8.867)).toBe(8.867)
  await expect(hook.result.current.frame(15)).rejects.toThrow('not held')
})

it('refuses, keeping nothing, when the video never says which picture it shows', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const silent = setup({ presents: false })
  silent.video.currentTime = 2
  let result: NativeChatVideoCapture | undefined
  void silent.hook.result.current.ensure(2).then((settled) => (result = settled))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000)
  })
  // Not the playhead's time instead: that is where the video was moved, not what it shows.
  expect(result).toEqual({ result: 'unreadable' })
  await expect(silent.hook.result.current.frame(2)).rejects.toThrow('not held')
  silent.hook.unmount()
  vi.useRealTimers()
  // An element with no way to say refuses at once.
  const unable = setup({ canAsk: false })
  unable.video.currentTime = 2
  expect(await captureAt(unable.hook, unable.video)).toEqual({ result: 'unreadable' })
  await expect(unable.hook.result.current.frame(2)).rejects.toThrow('not held')
})

it('refuses, rather than move the mark, when a move to the picture’s time shows its neighbour', async () => {
  // At 2 s the picture marked is the one at 1.9899 s. A move to its label, 1.99 s, shows the frame
  // before it, at 1.98 s, which a move to its own label would show again.
  const pictureAt: Pictures = (time) => (time === 2 ? 1.9899 : time === 1.99 ? 1.98 : time)
  const { video, hook } = setup({ pictureAt })
  video.currentTime = 2
  expect(await captureAt(hook, video)).toEqual({ result: 'unreadable' })
  // Neither the picture marked nor its neighbour is held under either time.
  await expect(hook.result.current.frame(1.99)).rejects.toThrow('not held')
  await expect(hook.result.current.frame(1.98)).rejects.toThrow('not held')
})

it('keeps a picture presented before its seek’s seeking event arrives', async () => {
  const { video, hook, seekingEventLate } = setup()
  seekingEventLate()
  // The picture at 3 s is presented, and only then is the seek to it announced.
  video.currentTime = 3
  expect(await captureAt(hook, video)).toEqual(held(3))
  expect(await drawnFrom(hook, 3)).toBe(3)
})

it('captures a seek’s picture presented before its seeked event, while it is still seeking', async () => {
  const { video, hook, pictureBeforeSeeked } = setup({ keepTimes: [1, 17.2] })
  pictureBeforeSeeked()
  video.currentTime = 17.2
  expect(await captureAt(hook, video)).toEqual(held(17.2))
  expect(await drawnFrom(hook, 17.2)).toBe(17.2)
  // Between two frames: the move to the picture's own time also presents before it is seeked.
  video.currentTime = 1.02
  expect(await captureAt(hook, video)).toEqual(held(1))
  expect(video.currentTime).toBe(1)
  expect(await drawnFrom(hook, 1)).toBe(1)
})

it('after a pause, a seek to the very playhead it paused at captures the picture shown', async () => {
  const { video, hook, playTo, pause } = setup({ keepTimes: [2.5] })
  // Playing, the picture at 2.5 s is presented; the playhead moves on 10 ms and pauses there.
  playTo(2.5)
  pause(2.51)
  // A seek to that very time presents no picture: the one on screen stays.
  video.currentTime = 2.51
  expect(await captureAt(hook, video)).toEqual(held(2.5))
  expect(await drawnFrom(hook, 2.5)).toBe(2.5)
})

it('after the file reloads, takes no picture of the load before as the one shown', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const { video, hook, presentLate } = setup()
  video.currentTime = 2
  // The same URL loads again, and only then comes the callback for a picture of the last load.
  video.dispatchEvent(new Event('emptied'))
  presentLate(2, performance.now() - 1000)
  let result: NativeChatVideoCapture | undefined
  void hook.result.current.ensure(2).then((settled) => (result = settled))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000)
  })
  // No picture of this load was presented: which one is shown is not known.
  expect(result).toEqual({ result: 'unreadable' })
  vi.useRealTimers()
  await expect(hook.result.current.frame(2)).rejects.toThrow('not held')
})

it('after playing, a seek from the transport takes no picture shown before it for the one after', async () => {
  const { video, hook, playTo, pause, presentLate } = setup({ keepTimes: [5] })
  const player = renderHook(() => useNativeChatVideoPlayer(video.currentSrc, undefined))
  player.result.current.videoRef.current = video
  // Playing, the picture at 2.5 s is presented, then the one at 2.533 s, whose callback is late.
  playTo(2.5)
  const presentedAt = performance.now() - 1
  pause()
  // The scrubber moves the video to 5 s; only then comes the callback for the 2.533 s picture.
  act(() => player.result.current.seek(5))
  presentLate(2.533, presentedAt)
  // A pin there is on the picture at 5 s, the one on screen.
  expect(await captureAt(hook, video)).toEqual(held(5))
  expect(await drawnFrom(hook, 5)).toBe(5)
})

it('playing an ended video starts it at 0, taking no picture of the end for one after it', async () => {
  const { video, hook, playToEnd, pause, presentLate } = setup({ keepTimes: [0] })
  const player = renderHook(() => useNativeChatVideoPlayer(video.currentSrc, undefined))
  player.result.current.videoRef.current = video
  playToEnd()
  const presentedAt = performance.now() - 1
  // Play moves the ended video to 0; only then comes a late callback for the end's picture.
  act(() => player.result.current.togglePlay())
  expect(video.currentTime).toBe(0)
  presentLate(19.967, presentedAt)
  pause()
  expect(await captureAt(hook, video)).toEqual(held(0))
  expect(await drawnFrom(hook, 0)).toBe(0)
})

it('after a fast reload, keeps the first picture presented before the emptied event', async () => {
  const { video, hook, reloadFast } = setup()
  video.currentTime = 2
  reloadFast(0)
  expect(await captureAt(hook, video)).toEqual(held(0))
  expect(await drawnFrom(hook, 0)).toBe(0)
})

it('after a reload, takes no picture presented at the very instant the load began', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const { video, hook, presentLate } = setup()
  video.currentTime = 2
  // A picture of the last load presented at the load's start: one callback comes before the
  // emptied event, one after it.
  const emptied = new Event('emptied')
  presentLate(2, emptied.timeStamp)
  video.dispatchEvent(emptied)
  presentLate(2, emptied.timeStamp)
  let result: NativeChatVideoCapture | undefined
  void hook.result.current.ensure(2).then((settled) => (result = settled))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000)
  })
  expect(result).toEqual({ result: 'unreadable' })
  vi.useRealTimers()
  await expect(hook.result.current.frame(2)).rejects.toThrow('not held')
})

it('keeps no capture when the video moved, played, emptied or changed file while it was read', async () => {
  const { video, hook, play, pause, swapSource } = setup()
  const readThen = (change: () => void): void => {
    duringRead = change
  }
  // A seek to the adjacent frame mid-read.
  video.currentTime = 1
  readThen(() => (video.currentTime = 1.034))
  expect(await captureAt(hook, video)).toEqual({ result: 'failed' })
  await expect(hook.result.current.frame(1)).rejects.toThrow('not held')
  // Another file loaded into the element mid-read: its picture isn't this video's frame.
  video.currentTime = 3
  readThen(() => swapSource('orca-media://grant/other.mp4'))
  expect(await captureAt(hook, video)).toEqual({ result: 'failed' })
  await expect(hook.result.current.frame(3)).rejects.toThrow('not held')
  video.currentTime = 1
  readThen(play)
  expect(await captureAt(hook, video)).toEqual({ result: 'failed' })
  await expect(hook.result.current.frame(1)).rejects.toThrow('not held')
  // Paused on its own file again, the next capture is held, drawn from its own picture.
  pause()
  swapSource('orca-media://grant/demo.mp4')
  video.currentTime = 5
  expect(await captureAt(hook, video)).toEqual(held(5))
  expect(await drawnFrom(hook, 5)).toBe(5)
  const { video: second, hook: secondHook } = setup()
  second.currentTime = 2
  readThen(() => second.dispatchEvent(new Event('emptied')))
  expect(await captureAt(secondHook, second)).toEqual({ result: 'failed' })
  await expect(secondHook.result.current.frame(2)).rejects.toThrow('not held')
  second.currentTime = 4
  expect(await captureAt(secondHook, second)).toEqual(held(4))
  expect(await drawnFrom(secondHook, 4)).toBe(4)
})

it('waits for a seek still decoding before it reads the frame', async () => {
  const { video, hook, holdSeeks, finishSeek } = setup()
  holdSeeks()
  video.currentTime = 3
  let settled = false
  let result!: Promise<NativeChatVideoCapture>
  act(() => {
    result = hook.result.current.ensure(3).finally(() => (settled = true))
  })
  // The previous picture is still on screen: the capture hasn't happened.
  await act(async () => {})
  expect(settled).toBe(false)
  await act(async () => {
    finishSeek()
    expect(await result).toEqual(held(3))
  })
  expect(await drawnFrom(hook, 3)).toBe(3)
})

it('waits for the first frame to be decoded: metadata alone has no picture yet', async () => {
  const { video, hook, decode } = setup()
  video.currentTime = 0.5
  // Size and length are known, but no frame is decoded yet.
  decode(1)
  let settled = false
  let result!: Promise<NativeChatVideoCapture>
  act(() => {
    result = hook.result.current.ensure(0.5).finally(() => (settled = true))
  })
  await act(async () => {})
  expect(settled).toBe(false)
  await expect(hook.result.current.frame(0.5)).rejects.toThrow('not held')
  decode(2)
  await act(async () => {
    video.dispatchEvent(new Event('loadeddata'))
    expect(await result).toEqual(held(0.5))
  })
  expect(await drawnFrom(hook, 0.5)).toBe(0.5)
})

/** Puts the picture in the viewer's viewport beside the notes panel: x 0 to 856 in a 1200 px
 *  window, with the panel on top of everything right of it. */
function besideNotesPanel({ layer, picture }: { layer: HTMLElement; picture: HTMLElement }): void {
  const viewport = document.createElement('div')
  viewport.setAttribute('data-native-chat-media-viewport', '')
  viewport.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 0, width: 856, height: 780 })
  picture.replaceWith(viewport)
  viewport.append(picture)
  const panel = document.createElement('section')
  document.body.append(panel)
  Object.defineProperty(document, 'elementFromPoint', {
    configurable: true,
    value: (x: number) => (x > 856 ? panel : layer)
  })
}

/** The picture's place for the full 1200 px width, before the viewer's new size reaches it. */
const fullWidthPlace = (): DOMRect => DOMRect.fromRect({ x: 96, y: 64, width: 1008, height: 567 })

it('a capture just after the viewer narrows reads the picture where it settles, not under the panel', async () => {
  const { video, hook, layer, picture } = setup()
  besideNotesPanel({ layer, picture })
  // The picture keeps its place for the full 1200 px width until the viewer's new size reaches
  // it, three frames after the click.
  let frames = 0
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames += 1
    callback(0)
    return 0
  })
  layer.getBoundingClientRect = () =>
    frames < 3 ? fullWidthPlace() : DOMRect.fromRect({ x: 20, y: 160, width: 816, height: 459 })
  video.currentTime = 1
  expect(await captureAt(hook, video)).toEqual(held(1))
  expect(await drawnFrom(hook, 1)).toBe(1)
})

it('a capture in a window that draws no frames gives up within its bound, keeping nothing', async () => {
  const { video, hook, layer, picture } = setup()
  besideNotesPanel({ layer, picture })
  layer.getBoundingClientRect = fullWidthPlace
  // No animation callbacks ever run.
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  video.currentTime = 1
  let result: NativeChatVideoCapture | undefined
  void hook.result.current.ensure(1).then((settled) => (result = settled))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000)
  })
  expect(result).toEqual({ result: 'failed' })
  vi.useRealTimers()
  await expect(hook.result.current.frame(1)).rejects.toThrow('not held')
})

it('refuses, showing the marks again, when the hidden marks never paint away', async () => {
  const { video, hook } = setup()
  // The picture already sits in its place, but the window draws no frames.
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  video.currentTime = 1
  let result: NativeChatVideoCapture | undefined
  void hook.result.current.ensure(1).then((settled) => (result = settled))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000)
  })
  // The screen may still show what was hidden: nothing is read into a frame.
  expect(result).toEqual({ result: 'failed' })
  expect(hook.result.current.capturing).toBe(false)
  vi.useRealTimers()
  await expect(hook.result.current.frame(1)).rejects.toThrow('not held')
})

it('refuses a frame something covers', async () => {
  const { video, hook, cover } = setup()
  // Something the capture can't hide sits over the picture: it is not sent.
  const dialog = document.createElement('div')
  document.body.append(dialog)
  cover(dialog)
  video.currentTime = 2
  expect(await captureAt(hook, video)).toEqual({ result: 'covered' })
  await expect(hook.result.current.frame(2)).rejects.toThrow('not held')
})

it('a second click waits for the first capture and finds its frame held', async () => {
  const { video, hook } = setup()
  video.currentTime = 2
  let finish!: () => void
  duringRead = () => new Promise<void>((resolve) => (finish = resolve))
  let first!: Promise<NativeChatVideoCapture>
  let second!: Promise<NativeChatVideoCapture>
  act(() => {
    first = hook.result.current.ensure(2)
    second = hook.result.current.ensure(2)
  })
  await vi.waitFor(() => expect(hook.result.current.capturing).toBe(true))
  await act(async () => finish())
  await act(async () => {
    expect(await first).toEqual(held(2))
    expect(await second).toEqual(held(2))
  })
  // The second click drew on the first capture, not a second one taken over it.
  expect(await readOf(hook, 2)).toBe(1)
  expect(hook.result.current.capturing).toBe(false)
})

it('holds a captured frame as this window’s bytes, made a Blob only while it is drawn', async () => {
  // A Blob's bytes are kept by the main process until this window collects the Blob.
  let blobs = 0
  const RealBlob = Blob
  vi.stubGlobal(
    'Blob',
    class extends RealBlob {
      constructor(...args: ConstructorParameters<typeof Blob>) {
        super(...args)
        blobs += 1
      }
    }
  )
  const { video, hook } = setup({ keepTimes: [1] })
  video.currentTime = 1
  expect(await captureAt(hook, video)).toEqual(held(1))
  expect(blobs).toBe(0)
  expect(await drawnFrom(hook, 1)).toBe(1)
  expect(blobs).toBe(1)
})

it('keeps the frame of a note still being written when another frame is captured', async () => {
  const { video, hook } = setup()
  video.currentTime = 1
  await captureAt(hook, video)
  // A note is being written on frame 1 (not added yet): its frame is kept.
  hook.rerender({ keep: [1] })
  video.currentTime = 2
  await captureAt(hook, video)
  video.currentTime = 3
  await captureAt(hook, video)
  expect(await drawnFrom(hook, 1)).toBe(1)
  // Frame 2 had no note and is not the newest: it was let go.
  await expect(hook.result.current.frame(2)).rejects.toThrow('not held')
})
