// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useNativeChatVideoFrames } from './use-native-chat-video-frames'

const shot = { png: new Uint8Array([137, 80, 78, 71]), width: 960, height: 540 }
const captureFrame = vi.fn(async (_rect: unknown) => shot)
const closed = vi.fn()

beforeEach(() => {
  captureFrame.mockReset()
  captureFrame.mockImplementation(async () => shot)
  closed.mockClear()
  Object.assign(window, { api: { nativeChat: { captureFrame } } })
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => ({ width: 960, height: 540, close: closed }))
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
})

function setup(keepTimes: readonly number[] = []) {
  const video = document.createElement('video')
  Object.defineProperty(video, 'duration', { value: 4 })
  let paused = true
  Object.defineProperty(video, 'paused', { get: () => paused })
  let seeking = false
  Object.defineProperty(video, 'seeking', { get: () => seeking })
  const layer = document.createElement('div')
  layer.getBoundingClientRect = () =>
    DOMRect.fromRect({ x: 10.4, y: 20.6, width: 640, height: 360 })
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
    seek: (to: boolean) => (seeking = to)
  }
}

it('captures each frame once, from the picture’s whole pixels', async () => {
  const { video, hook } = setup()
  video.currentTime = 1
  await act(async () => {
    expect(await hook.result.current.ensure(1)).toBe('held')
  })
  // Inset to whole pixels so no letterbox edge is in the frame.
  expect(captureFrame).toHaveBeenCalledWith({ x: 11, y: 21, width: 639, height: 359 })
  await act(async () => {
    expect(await hook.result.current.ensure(1)).toBe('held')
  })
  expect(captureFrame).toHaveBeenCalledTimes(1)
  // The next frame of a 60 fps video is its own frame, with its own capture.
  video.currentTime = 1.017
  await act(async () => {
    expect(await hook.result.current.ensure(1.017)).toBe('held')
  })
  expect(captureFrame).toHaveBeenCalledTimes(2)
})

it('keeps no capture when the video moved or played while it was read', async () => {
  const { video, hook, play } = setup()
  video.currentTime = 1
  captureFrame.mockImplementationOnce(async () => {
    // An adjacent frame: a seek of one frame at 30 fps.
    video.currentTime = 1.034
    return shot
  })
  await act(async () => {
    expect(await hook.result.current.ensure(1)).toBe('failed')
  })
  video.currentTime = 1
  captureFrame.mockImplementationOnce(async () => {
    play()
    return shot
  })
  await act(async () => {
    expect(await hook.result.current.ensure(1)).toBe('failed')
  })
  // Nothing was published for that time: drawing it fails rather than use the wrong picture.
  await expect(hook.result.current.frame(1)).rejects.toThrow('not held')
})

it('waits for a seek still decoding before it reads the frame', async () => {
  const { video, hook, seek } = setup()
  video.currentTime = 3
  seek(true)
  let result!: Promise<string>
  act(() => {
    result = hook.result.current.ensure(3)
  })
  // The previous picture is still on screen: nothing is read yet.
  await act(async () => {})
  expect(captureFrame).not.toHaveBeenCalled()
  seek(false)
  await act(async () => {
    video.dispatchEvent(new Event('seeked'))
    expect(await result).toBe('held')
  })
  expect(captureFrame).toHaveBeenCalledTimes(1)
})

it('a second click waits for the first capture and finds its frame held', async () => {
  const { video, hook } = setup()
  video.currentTime = 2
  let finish!: () => void
  captureFrame.mockImplementationOnce(
    () => new Promise((resolve) => (finish = () => resolve(shot)))
  )
  let first!: Promise<string>
  let second!: Promise<string>
  act(() => {
    first = hook.result.current.ensure(2)
    second = hook.result.current.ensure(2)
  })
  await vi.waitFor(() => expect(captureFrame).toHaveBeenCalledTimes(1))
  expect(hook.result.current.capturing).toBe(true)
  await act(async () => finish())
  await act(async () => {
    expect(await first).toBe('held')
    expect(await second).toBe('held')
  })
  expect(captureFrame).toHaveBeenCalledTimes(1)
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
  const drawn = await hook.result.current.frame(1)
  expect(drawn).toMatchObject({ width: 960, height: 540 })
  // Frame 2 had no note and is not the newest: it was let go.
  await expect(hook.result.current.frame(2)).rejects.toThrow('not held')
})

it('draws a note on its own captured frame and releases the decode', async () => {
  const { video, hook } = setup()
  video.currentTime = 1
  await act(async () => void (await hook.result.current.ensure(1)))
  const drawn = await hook.result.current.frame(1)
  expect(drawn).toMatchObject({ width: 960, height: 540 })
  drawn.release?.()
  expect(closed).toHaveBeenCalledTimes(1)
})
