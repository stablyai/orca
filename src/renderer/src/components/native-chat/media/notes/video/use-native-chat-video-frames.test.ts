// @vitest-environment happy-dom
// Each note is drawn on the picture that was on screen, decoded and uncovered, at its own frame.
// Every capture here returns different bytes, and a drawn frame reports which capture it came from
// (its width is the PNG's byte length), so each test checks the picture a note would be drawn on.
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useNativeChatVideoFrames } from './use-native-chat-video-frames'

let captures = 0
const captureFrame = vi.fn(async (_rect: unknown) => {
  captures += 1
  // Capture n is n + 3 bytes long: the drawn frame's width names it.
  return { png: new Uint8Array(captures + 3), width: 960, height: 540 }
})
const closed = vi.fn()
const captured = (n: number): number => n + 3

beforeEach(() => {
  captures = 0
  captureFrame.mockClear()
  closed.mockClear()
  Object.assign(window, { api: { nativeChat: { captureFrame } } })
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async (png: Blob) => ({ width: png.size, height: 540, close: closed }))
  )
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callback(0)
    return 0
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

function setup(keepTimes: readonly number[] = []) {
  const video = document.createElement('video')
  Object.defineProperty(video, 'duration', { value: 4 })
  let paused = true
  Object.defineProperty(video, 'paused', { get: () => paused })
  let seeking = false
  Object.defineProperty(video, 'seeking', { get: () => seeking })
  // HAVE_ENOUGH_DATA: decoded and playable.
  let readyState = 4
  Object.defineProperty(video, 'readyState', { get: () => readyState })
  let currentSrc = 'orca-media://grant/demo.mp4'
  Object.defineProperty(video, 'currentSrc', { get: () => currentSrc })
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
    seek: (to: boolean) => (seeking = to),
    decode: (state: number) => (readyState = state),
    swapSource: (src: string) => (currentSrc = src),
    cover: (element: Element) => (onTop = element)
  }
}

const drawnFrom = async (hook: ReturnType<typeof setup>['hook'], time: number): Promise<number> =>
  (await hook.result.current.frame(time)).width

it('captures the picture’s whole pixels, and a frame once: asking again keeps the first', async () => {
  // Notes are on both frames, so both are kept.
  const { video, hook } = setup([1, 1.017])
  video.currentTime = 1
  await act(async () => {
    expect(await hook.result.current.ensure(1)).toBe('held')
    expect(await hook.result.current.ensure(1)).toBe('held')
  })
  // Inset to whole pixels so no letterbox edge is in the frame.
  expect(captureFrame.mock.calls[0]?.[0]).toEqual({ x: 11, y: 21, width: 639, height: 359 })
  expect(await drawnFrom(hook, 1)).toBe(captured(1))
  // The next frame of a 60 fps video is its own frame, drawn on its own picture.
  video.currentTime = 1.017
  await act(async () => {
    expect(await hook.result.current.ensure(1.017)).toBe('held')
  })
  expect(await drawnFrom(hook, 1.017)).toBe(captured(2))
  expect(await drawnFrom(hook, 1)).toBe(captured(1))
})

it('keeps no capture when the video moved, played or changed file while it was read', async () => {
  const { video, hook, play, swapSource } = setup()
  video.currentTime = 1
  captureFrame.mockImplementationOnce(async () => {
    // An adjacent frame: a seek of one frame at 30 fps.
    video.currentTime = 1.034
    return { png: new Uint8Array(4), width: 960, height: 540 }
  })
  await act(async () => {
    expect(await hook.result.current.ensure(1)).toBe('failed')
  })
  video.currentTime = 1
  captureFrame.mockImplementationOnce(async () => {
    play()
    return { png: new Uint8Array(4), width: 960, height: 540 }
  })
  await act(async () => {
    expect(await hook.result.current.ensure(1)).toBe('failed')
  })
  // Nothing was published for that time: drawing it fails rather than use the wrong picture.
  await expect(hook.result.current.frame(1)).rejects.toThrow('not held')
  // Another file loaded into the element mid-read: its picture isn't this video's frame.
  video.currentTime = 2
  captureFrame.mockImplementationOnce(async () => {
    swapSource('orca-media://grant/other.mp4')
    return { png: new Uint8Array(4), width: 960, height: 540 }
  })
  await act(async () => {
    expect(await hook.result.current.ensure(2)).toBe('failed')
  })
  await expect(hook.result.current.frame(2)).rejects.toThrow('not held')
})

it('waits for a seek still decoding before it reads the frame', async () => {
  const { video, hook, seek } = setup()
  video.currentTime = 3
  seek(true)
  let settled = false
  let result!: Promise<string>
  act(() => {
    result = hook.result.current.ensure(3).finally(() => (settled = true))
  })
  // The previous picture is still on screen: the capture hasn't happened.
  await act(async () => {})
  expect(settled).toBe(false)
  seek(false)
  await act(async () => {
    video.dispatchEvent(new Event('seeked'))
    expect(await result).toBe('held')
  })
  expect(await drawnFrom(hook, 3)).toBe(captured(1))
})

it('waits for the first frame to be decoded: metadata alone has no picture yet', async () => {
  const { video, hook, decode } = setup()
  video.currentTime = 0.5
  // Size and length are known, but no frame is decoded yet.
  decode(1)
  let settled = false
  let result!: Promise<string>
  act(() => {
    result = hook.result.current.ensure(0.5).finally(() => (settled = true))
  })
  await act(async () => {})
  expect(settled).toBe(false)
  await expect(hook.result.current.frame(0.5)).rejects.toThrow('not held')
  decode(2)
  await act(async () => {
    video.dispatchEvent(new Event('loadeddata'))
    expect(await result).toBe('held')
  })
  expect(await drawnFrom(hook, 0.5)).toBe(captured(1))
})

it('hides toasts and popovers while the screen is read, and refuses a frame something covers', async () => {
  const { video, hook, cover } = setup()
  const toaster = document.createElement('ol')
  toaster.dataset.sonnerToaster = ''
  document.body.append(toaster)
  let toasterWhileRead: string | null = null
  captureFrame.mockImplementationOnce(async () => {
    toasterWhileRead = toaster.style.visibility
    return { png: new Uint8Array(4), width: 960, height: 540 }
  })
  video.currentTime = 1
  await act(async () => {
    expect(await hook.result.current.ensure(1)).toBe('held')
  })
  expect(toasterWhileRead).toBe('hidden')
  // Shown again once read.
  expect(toaster.style.visibility).toBe('')
  // Something the capture can't hide sits over the picture: it is not sent.
  const dialog = document.createElement('div')
  document.body.append(dialog)
  cover(dialog)
  video.currentTime = 2
  await act(async () => {
    expect(await hook.result.current.ensure(2)).toBe('covered')
  })
  await expect(hook.result.current.frame(2)).rejects.toThrow('not held')
})

it('a second click waits for the first capture and finds its frame held', async () => {
  const { video, hook } = setup()
  video.currentTime = 2
  let finish!: () => void
  captureFrame.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        captures += 1
        finish = () => resolve({ png: new Uint8Array(captured(1)), width: 960, height: 540 })
      })
  )
  let first!: Promise<string>
  let second!: Promise<string>
  act(() => {
    first = hook.result.current.ensure(2)
    second = hook.result.current.ensure(2)
  })
  await vi.waitFor(() => expect(hook.result.current.capturing).toBe(true))
  await act(async () => finish())
  await act(async () => {
    expect(await first).toBe('held')
    expect(await second).toBe('held')
  })
  // The second click drew on the first capture, not a second one taken over it.
  expect(await drawnFrom(hook, 2)).toBe(captured(1))
  expect(hook.result.current.capturing).toBe(false)
})

it('keeps the frame of a note still being written when another frame is captured', async () => {
  const { video, hook } = setup()
  video.currentTime = 1
  await act(async () => void (await hook.result.current.ensure(1)))
  // A note is being written on frame 1 (not added yet): its frame is kept.
  hook.rerender({ keep: [1] })
  video.currentTime = 2
  await act(async () => void (await hook.result.current.ensure(2)))
  video.currentTime = 3
  await act(async () => void (await hook.result.current.ensure(3)))
  expect(await drawnFrom(hook, 1)).toBe(captured(1))
  // Frame 2 had no note and is not the newest: it was let go.
  await expect(hook.result.current.frame(2)).rejects.toThrow('not held')
})

it('draws a note on its own captured frame and releases the decode', async () => {
  const { video, hook } = setup()
  video.currentTime = 1
  await act(async () => void (await hook.result.current.ensure(1)))
  const drawn = await hook.result.current.frame(1)
  expect(drawn.width).toBe(captured(1))
  drawn.release?.()
  expect(closed).toHaveBeenCalledTimes(1)
})
