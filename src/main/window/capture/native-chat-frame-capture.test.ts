import type { IpcMainInvokeEvent, NativeImage, WebContents } from 'electron'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: vi.fn() },
  nativeImage: { createFromBitmap: vi.fn() },
  screen: { getDisplayMatching: vi.fn() },
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn() }
}))
vi.mock('../clipboard/clipboard-ipc-sender-trust', () => ({
  assertTrustedClipboardSender: vi.fn((event: { trusted?: boolean }) => {
    if (!event.trusted) {
      throw new Error('Untrusted sender')
    }
  })
}))

import {
  captureNativeChatFrame,
  nativeChatFrameCaptureRect,
  planNativeChatFrameCapture,
  registerNativeChatFrameCaptureChannel,
  NATIVE_CHAT_FRAME_CAPTURE_MAX_BYTES,
  NATIVE_CHAT_FRAME_CAPTURE_MAX_OUTPUT_PIXELS,
  NATIVE_CHAT_FRAME_CAPTURE_OUTPUT_EDGE,
  NATIVE_CHAT_FRAME_CAPTURE_PEAK_BYTES,
  NATIVE_CHAT_FRAME_CAPTURE_TILE_EDGE
} from './native-chat-frame-capture'

type FakeImage = {
  isEmpty: () => boolean
  getSize: () => { width: number; height: number }
  resize: (size: { width: number; height: number }) => FakeImage
  toBitmap: () => Buffer
  toPNG: () => Buffer
}

/** An image of `width`×`height` whose every pixel is `fill`, encoding to `pngBytes` bytes. */
function image(width: number, height: number, fill = 7, pngBytes = 16): FakeImage {
  return {
    isEmpty: () => width === 0,
    getSize: () => ({ width, height }),
    resize: (size) => image(size.width, size.height, fill, Math.floor(pngBytes * 0.5)),
    toBitmap: () => Buffer.alloc(width * height * 4, fill),
    toPNG: () => Buffer.alloc(pngBytes, 1)
  }
}

function contents(scale: number, zoom = 1) {
  const capturePage = vi.fn(async (rect: { width: number; height: number }, _options?: unknown) =>
    image(Math.round(rect.width * scale), Math.round(rect.height * scale))
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: capture reads only these WebContents members.
  const fake = {
    getZoomFactor: () => zoom,
    capturePage,
    isDestroyed: () => false,
    getBackgroundThrottling: () => false,
    setBackgroundThrottling: vi.fn()
  } as unknown as WebContents
  return { fake, capturePage }
}

const fromBitmap = (pngBytes = 16) =>
  vi.fn((bitmap: Buffer, size: { width: number; height: number }) => {
    expect(bitmap.byteLength).toBe(size.width * size.height * 4)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the capture reads only the FakeImage members.
    return image(size.width, size.height, 7, pngBytes) as unknown as NativeImage
  })

describe('nativeChatFrameCaptureRect', () => {
  it('accepts a measured rect and refuses anything else', () => {
    expect(nativeChatFrameCaptureRect({ x: 10, y: 20, width: 640, height: 360 })).toEqual({
      x: 10,
      y: 20,
      width: 640,
      height: 360
    })
    for (const bad of [
      null,
      'rect',
      { x: 0, y: 0, width: 0, height: 10 },
      { x: -1, y: 0, width: 10, height: 10 },
      { x: 0, y: 0, width: Number.NaN, height: 10 },
      { x: 0, y: 0, width: 10 },
      { x: 0, y: 0, width: 100_000, height: 10 }
    ]) {
      expect(() => nativeChatFrameCaptureRect(bad)).toThrow('Invalid frame rect')
    }
  })
})

describe('planNativeChatFrameCapture', () => {
  const sixK = { zoomFactor: 1, viewport: { width: 3008, height: 1692 }, scaleFactor: 2 }

  it('reads a full 6K frame in tiles of at most 1024 device pixels within the peak budget', () => {
    const plan = planNativeChatFrameCapture({ x: 0, y: 0, width: 3008, height: 1692 }, sixK)
    for (const { source } of plan.tiles) {
      expect(source.width * 2).toBeLessThanOrEqual(NATIVE_CHAT_FRAME_CAPTURE_TILE_EDGE)
      expect(source.height * 2).toBeLessThanOrEqual(NATIVE_CHAT_FRAME_CAPTURE_TILE_EDGE)
    }
    expect(Math.max(plan.output.width, plan.output.height)).toBeLessThanOrEqual(
      NATIVE_CHAT_FRAME_CAPTURE_OUTPUT_EDGE
    )
    expect(plan.output.width * plan.output.height).toBeLessThanOrEqual(
      NATIVE_CHAT_FRAME_CAPTURE_MAX_OUTPUT_PIXELS
    )
    expect(plan.peakBytes).toBeLessThanOrEqual(NATIVE_CHAT_FRAME_CAPTURE_PEAK_BYTES)
    // The tiles cover the output exactly, edge to edge, with no gap or overlap.
    const covered = plan.tiles.reduce((sum, { target }) => sum + target.width * target.height, 0)
    expect(covered).toBe(plan.output.width * plan.output.height)
  })

  it('keeps a square 5K frame inside the pixel and peak limits', () => {
    const plan = planNativeChatFrameCapture(
      { x: 0, y: 0, width: 2880, height: 2880 },
      { zoomFactor: 1, viewport: { width: 2880, height: 2880 }, scaleFactor: 2 }
    )
    expect(plan.output.width * plan.output.height).toBeLessThanOrEqual(
      NATIVE_CHAT_FRAME_CAPTURE_MAX_OUTPUT_PIXELS
    )
    expect(plan.peakBytes).toBeLessThanOrEqual(NATIVE_CHAT_FRAME_CAPTURE_PEAK_BYTES)
  })

  it('reads only the part the window paints, in window points', () => {
    const plan = planNativeChatFrameCapture(
      { x: 600, y: 400, width: 400, height: 300 },
      { zoomFactor: 1.25, viewport: { width: 1000, height: 600 }, scaleFactor: 1 }
    )
    // 750..1000 × 500..600 of a 1000×600 window: the rest is off its edge.
    expect(plan.tiles).toEqual([
      {
        source: { x: 750, y: 500, width: 250, height: 100 },
        target: { x: 0, y: 0, width: 250, height: 100 }
      }
    ])
  })

  it('refuses a frame that is not on screen at all', () => {
    expect(() =>
      planNativeChatFrameCapture(
        { x: 2000, y: 0, width: 100, height: 100 },
        { zoomFactor: 1, viewport: { width: 1000, height: 600 }, scaleFactor: 1 }
      )
    ).toThrow('not on screen')
  })
})

describe('captureNativeChatFrame', () => {
  const env = (scaleFactor: number, pngBytes = 16) => ({
    viewport: { width: 4000, height: 3000 },
    scaleFactor,
    fromBitmap: fromBitmap(pngBytes)
  })

  it('assembles the tiles into one PNG of the planned size', async () => {
    const { fake, capturePage } = contents(2)
    const result = await captureNativeChatFrame(
      fake,
      { x: 0, y: 0, width: 1200, height: 600 },
      env(2)
    )
    // 1200×600 points at 2x are 2400×1200 device pixels: 512-point tiles, 3 across and 2 down.
    expect(capturePage).toHaveBeenCalledTimes(6)
    for (const [rect, options] of capturePage.mock.calls) {
      expect(rect.width).toBeLessThanOrEqual(512)
      expect(rect.height).toBeLessThanOrEqual(512)
      expect(options).toEqual({ stayHidden: true })
    }
    expect(result.width).toBeLessThanOrEqual(NATIVE_CHAT_FRAME_CAPTURE_OUTPUT_EDGE)
    expect(result.width / result.height).toBeCloseTo(2, 1)
    expect(result.png.byteLength).toBe(16)
  })

  it('draws an encoding over the byte limit smaller, then refuses', async () => {
    const { fake } = contents(1)
    const over = NATIVE_CHAT_FRAME_CAPTURE_MAX_BYTES + 1
    const smaller = await captureNativeChatFrame(
      fake,
      { x: 0, y: 0, width: 800, height: 400 },
      env(1, over)
    )
    expect(smaller.png.byteLength).toBeLessThanOrEqual(NATIVE_CHAT_FRAME_CAPTURE_MAX_BYTES)
    expect(smaller.width).toBe(600)

    const stubborn = (width: number, height: number): FakeImage => ({
      ...image(width, height),
      resize: (size) => stubborn(size.width, size.height),
      toPNG: () => Buffer.alloc(over)
    })
    const refuses = {
      ...env(1),
      fromBitmap: vi.fn(
        (_: Buffer, size: { width: number; height: number }) =>
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the capture reads only the FakeImage members.
          stubborn(size.width, size.height) as unknown as NativeImage
      )
    }
    await expect(
      captureNativeChatFrame(fake, { x: 0, y: 0, width: 800, height: 400 }, refuses)
    ).rejects.toThrow('too large')
  })

  it('fails rather than return an empty frame', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
    const fake = {
      getZoomFactor: () => 1,
      capturePage: vi.fn(async () => image(0, 0)),
      isDestroyed: () => false,
      getBackgroundThrottling: () => false,
      setBackgroundThrottling: vi.fn()
    } as unknown as WebContents
    await expect(
      captureNativeChatFrame(fake, { x: 0, y: 0, width: 10, height: 10 }, env(1))
    ).rejects.toThrow('Nothing was drawn to capture')
  })

  it('runs one capture at a time', async () => {
    let active = 0
    let most = 0
    const { fake, capturePage } = contents(1)
    capturePage.mockImplementation(async (rect: { width: number; height: number }) => {
      active += 1
      most = Math.max(most, active)
      // A macrotask yield: captures that were not serialized would overlap here.
      await new Promise((resolve) => setTimeout(resolve, 0))
      active -= 1
      return image(rect.width, rect.height)
    })
    await Promise.all([
      captureNativeChatFrame(fake, { x: 0, y: 0, width: 100, height: 100 }, env(1)),
      captureNativeChatFrame(fake, { x: 0, y: 0, width: 100, height: 100 }, env(1)),
      // A failure does not stop the captures after it.
      captureNativeChatFrame(fake, { x: 9000, y: 0, width: 100, height: 100 }, env(1)).catch(
        () => null
      ),
      captureNativeChatFrame(fake, { x: 0, y: 0, width: 100, height: 100 }, env(1))
    ])
    expect(most).toBe(1)
  })
})

describe('registerNativeChatFrameCaptureChannel', () => {
  it('answers only the trusted main window renderer', async () => {
    const handlers = new Map<string, (event: IpcMainInvokeEvent, rect: unknown) => unknown>()
    registerNativeChatFrameCaptureChannel({
      handle: (channel, listener) => handlers.set(channel, listener)
    })
    const handler = handlers.get('nativeChat:captureFrame')!
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the trust check reads only this field.
    const untrusted = { trusted: false, sender: {} } as unknown as IpcMainInvokeEvent
    await expect(async () =>
      handler(untrusted, { x: 0, y: 0, width: 10, height: 10 })
    ).rejects.toThrow('Untrusted sender')
  })
})
