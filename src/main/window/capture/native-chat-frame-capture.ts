import {
  BrowserWindow,
  nativeImage,
  screen,
  type IpcMainInvokeEvent,
  type NativeImage,
  type WebContents
} from 'electron'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { assertTrustedClipboardSender } from '../clipboard/clipboard-ipc-sender-trust'
import type { IpcHandleRegistrar } from '../../ipc/lazy-ipc-handle-group'
import { admitNativeChatMediaWork } from './native-chat-media-admission'
import {
  GENERATED_NOTE_IMAGE_MAX_BYTES,
  GENERATED_NOTE_IMAGE_MAX_EDGE
} from '../../../shared/native-chat/media-notes/generated-note-image'

/** The largest frame rect accepted, in CSS pixels: far beyond any window, so only junk is refused. */
export const NATIVE_CHAT_FRAME_CAPTURE_MAX_EDGE = 16_384
/** Each screen read is at most this many device pixels on an edge, so a 5K or 6K window is read in
 *  pieces rather than as one full-size bitmap. */
export const NATIVE_CHAT_FRAME_CAPTURE_TILE_EDGE = 1024
/** The frame is assembled at most this long on its long edge: the size notes images are drawn at. */
export const NATIVE_CHAT_FRAME_CAPTURE_OUTPUT_EDGE = GENERATED_NOTE_IMAGE_MAX_EDGE
/** And at most this many pixels, so the assembled bitmap and its image stay inside the budget. */
export const NATIVE_CHAT_FRAME_CAPTURE_MAX_OUTPUT_PIXELS = 2_000_000
/** The encoded frame is at most the notes-image byte limit; a larger one is drawn smaller. */
export const NATIVE_CHAT_FRAME_CAPTURE_MAX_BYTES = GENERATED_NOTE_IMAGE_MAX_BYTES
/** What one capture may hold at once in this process, by the plan's own count. */
export const NATIVE_CHAT_FRAME_CAPTURE_PEAK_BYTES = 32 * 1024 * 1024

const FIT_STEPS = 4
const FIT_SCALE = 0.75

export type NativeChatFrameCaptureRect = { x: number; y: number; width: number; height: number }

const FrameRect = lazyZodSchema(() =>
  z.object({
    x: z.number().finite().min(0),
    y: z.number().finite().min(0),
    width: z.number().finite().min(1).max(NATIVE_CHAT_FRAME_CAPTURE_MAX_EDGE),
    height: z.number().finite().min(1).max(NATIVE_CHAT_FRAME_CAPTURE_MAX_EDGE)
  })
)

/** The frame rect the renderer measured, checked: finite, inside the window's origin, with area. */
export function nativeChatFrameCaptureRect(rect: unknown): NativeChatFrameCaptureRect {
  const parsed = FrameRect.safeParse(rect)
  if (!parsed.success) {
    throw new Error('Invalid frame rect')
  }
  return parsed.data
}

export type NativeChatFrameCapturePlan = {
  /** The output image's size. */
  output: { width: number; height: number }
  /** Each screen read (window points) and where it goes in the output (pixels). */
  tiles: { source: NativeChatFrameCaptureRect; target: NativeChatFrameCaptureRect }[]
  /** The most this capture holds at once: the assembled bitmap and its image, three tile-sized
   *  bitmaps (the read, its resize and its pixels) and the encoded PNG. */
  peakBytes: number
}

type BitmapImageFactory = (bitmap: Buffer, size: { width: number; height: number }) => NativeImage

function scaleCaptureRect(
  rect: NativeChatFrameCaptureRect,
  zoomFactor: number
): NativeChatFrameCaptureRect {
  const zoom = Number.isFinite(zoomFactor) && zoomFactor > 0 ? zoomFactor : 1
  return {
    x: Math.max(0, Math.round(rect.x * zoom)),
    y: Math.max(0, Math.round(rect.y * zoom)),
    width: Math.round(rect.width * zoom),
    height: Math.round(rect.height * zoom)
  }
}

async function withContentPaintingWhileHidden<T>(
  contents: WebContents,
  body: () => Promise<T>
): Promise<T> {
  const restore = !contents.isDestroyed() && contents.getBackgroundThrottling()
  if (restore) {
    contents.setBackgroundThrottling(false)
  }
  try {
    return await body()
  } finally {
    if (restore && !contents.isDestroyed()) {
      contents.setBackgroundThrottling(true)
    }
  }
}

/** How a frame rect is read: clipped to what the window paints, cut into tiles no larger than the
 *  tile edge in device pixels, and scaled to an output within the edge and pixel limits. Throws
 *  when nothing of it is on screen or the work would exceed the peak budget. */
export function planNativeChatFrameCapture(
  rect: NativeChatFrameCaptureRect,
  env: { zoomFactor: number; viewport: { width: number; height: number }; scaleFactor: number }
): NativeChatFrameCapturePlan {
  const points = scaleCaptureRect(rect, env.zoomFactor)
  const left = Math.max(0, points.x)
  const top = Math.max(0, points.y)
  const right = Math.min(Math.floor(env.viewport.width), points.x + points.width)
  const bottom = Math.min(Math.floor(env.viewport.height), points.y + points.height)
  const width = right - left
  const height = bottom - top
  if (width < 1 || height < 1) {
    throw new Error('The frame is not on screen')
  }
  const scale = Number.isFinite(env.scaleFactor) && env.scaleFactor > 0 ? env.scaleFactor : 1
  const deviceWidth = width * scale
  const deviceHeight = height * scale
  const fit = Math.min(
    1,
    NATIVE_CHAT_FRAME_CAPTURE_OUTPUT_EDGE / Math.max(deviceWidth, deviceHeight),
    Math.sqrt(NATIVE_CHAT_FRAME_CAPTURE_MAX_OUTPUT_PIXELS / (deviceWidth * deviceHeight))
  )
  const output = {
    width: Math.max(1, Math.floor(deviceWidth * fit)),
    height: Math.max(1, Math.floor(deviceHeight * fit))
  }
  const tileEdge = Math.max(1, Math.floor(NATIVE_CHAT_FRAME_CAPTURE_TILE_EDGE / scale))
  const tiles: NativeChatFrameCapturePlan['tiles'] = []
  for (let y = top; y < bottom; y += tileEdge) {
    for (let x = left; x < right; x += tileEdge) {
      const source = {
        x,
        y,
        width: Math.min(tileEdge, right - x),
        height: Math.min(tileEdge, bottom - y)
      }
      // Edges are rounded from the source positions, so neighbouring tiles meet without a gap.
      const x0 = Math.round(((x - left) / width) * output.width)
      const x1 = Math.round(((x + source.width - left) / width) * output.width)
      const y0 = Math.round(((y - top) / height) * output.height)
      const y1 = Math.round(((y + source.height - top) / height) * output.height)
      if (x1 > x0 && y1 > y0) {
        tiles.push({ source, target: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } })
      }
    }
  }
  const tileBytes = NATIVE_CHAT_FRAME_CAPTURE_TILE_EDGE ** 2 * 4
  const peakBytes =
    2 * output.width * output.height * 4 + 3 * tileBytes + NATIVE_CHAT_FRAME_CAPTURE_MAX_BYTES
  if (peakBytes > NATIVE_CHAT_FRAME_CAPTURE_PEAK_BYTES) {
    throw new Error('The frame is too large to capture')
  }
  return { output, tiles, peakBytes }
}

export type NativeChatFrameCaptureEnv = {
  viewport: { width: number; height: number }
  scaleFactor: number
  fromBitmap: BitmapImageFactory
}

/** The pixels on screen inside `rect` (CSS pixels of the sender's page) as a PNG within the notes
 *  image limits. Why a screen capture: a video served by the media scheme taints a canvas, so the
 *  renderer can't read its frame itself. One at a time with every other capture and notes-image
 *  save in this process (a shared admission), across windows and chats. */
export function captureNativeChatFrame(
  contents: WebContents,
  rect: NativeChatFrameCaptureRect,
  /** Read once admitted: the window may be resized or moved to another display while waiting. */
  readEnv: () => NativeChatFrameCaptureEnv
): Promise<{ png: Uint8Array; width: number; height: number }> {
  return admitNativeChatMediaWork(() => captureNow(contents, rect, readEnv()))
}

async function captureNow(
  contents: WebContents,
  rect: NativeChatFrameCaptureRect,
  env: NativeChatFrameCaptureEnv
): Promise<{ png: Uint8Array; width: number; height: number }> {
  const plan = planNativeChatFrameCapture(rect, { ...env, zoomFactor: contents.getZoomFactor() })
  const { output } = plan
  const pixels = await withContentPaintingWhileHidden(contents, async () => {
    const outputBytes = output.width * output.height * 4
    let assembled = plan.tiles.length === 1 ? undefined : Buffer.alloc(outputBytes)
    for (const { source, target } of plan.tiles) {
      const shot = await contents.capturePage(source, { stayHidden: true })
      if (shot.isEmpty()) {
        throw new Error('Nothing was drawn to capture')
      }
      const { width, height } = shot.getSize()
      const sized =
        width === target.width && height === target.height
          ? shot
          : shot.resize({ width: target.width, height: target.height, quality: 'best' })
      const tile = sized.toBitmap()
      // A single tile already contains the full frame when its bitmap has the expected size.
      if (!assembled && tile.byteLength === outputBytes) {
        return tile
      }
      assembled ??= Buffer.alloc(outputBytes)
      copyRows(assembled, output.width, tile, target)
    }
    return assembled ?? Buffer.alloc(outputBytes)
  })
  let image: NativeImage = env.fromBitmap(pixels, output)
  let png = image.toPNG()
  for (let step = 0; png.byteLength > NATIVE_CHAT_FRAME_CAPTURE_MAX_BYTES; step += 1) {
    if (step >= FIT_STEPS) {
      throw new Error('The frame is too large to capture')
    }
    const size = image.getSize()
    image = image.resize({
      width: Math.max(1, Math.round(size.width * FIT_SCALE)),
      height: Math.max(1, Math.round(size.height * FIT_SCALE)),
      quality: 'best'
    })
    png = image.toPNG()
  }
  const size = image.getSize()
  // The encoded Buffer itself (a Uint8Array): the plan counts the PNG once, so it isn't copied.
  return { png, width: size.width, height: size.height }
}

/** Copies a tile's rows (same pixel format) into the assembled bitmap at its target. */
function copyRows(
  into: Buffer,
  intoWidth: number,
  tile: Buffer,
  target: NativeChatFrameCaptureRect
): void {
  const rowBytes = target.width * 4
  for (let row = 0; row < target.height; row += 1) {
    tile.copy(
      into,
      ((target.y + row) * intoWidth + target.x) * 4,
      row * rowBytes,
      (row + 1) * rowBytes
    )
  }
}

/** The sender window's painted area and display scale, read when the capture runs. */
function frameCaptureEnv(contents: WebContents): NativeChatFrameCaptureEnv {
  const window = BrowserWindow.fromWebContents(contents)
  if (!window || window.isDestroyed()) {
    throw new Error('No window to capture')
  }
  const bounds = window.getContentBounds()
  return {
    viewport: { width: bounds.width, height: bounds.height },
    scaleFactor: screen.getDisplayMatching(window.getBounds()).scaleFactor,
    fromBitmap: (bitmap, size) => nativeImage.createFromBitmap(bitmap, size)
  }
}

/** Registers the capture channel; loaded on the first capture. */
export function registerNativeChatFrameCaptureChannel(ipc: IpcHandleRegistrar): void {
  ipc.handle('nativeChat:captureFrame', async (event: IpcMainInvokeEvent, rect: unknown) => {
    // The main window's renderer only, as for generated images.
    assertTrustedClipboardSender(event)
    return captureNativeChatFrame(event.sender, nativeChatFrameCaptureRect(rect), () =>
      frameCaptureEnv(event.sender)
    )
  })
}
