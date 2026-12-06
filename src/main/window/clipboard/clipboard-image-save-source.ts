import { nativeImage } from 'electron'
import { open } from 'node:fs/promises'
import { CLIPBOARD_IMAGE_TOO_LARGE_ERROR } from '../../../shared/clipboard/clipboard-image'
import type { ClipboardImageDimensions } from '../../../shared/clipboard/clipboard-image'
import { readRasterImageDimensions } from '../../../shared/file-preview/raster-image-dimensions'
import { encodeClipboardNativeImagePng } from './clipboard-image-png-encode'
import { clipboardFormatSnapshot } from './clipboard-formats'
import { readClipboardImageSource } from './clipboard-image-source'
import { readClipboardNativeImage } from './clipboard-native-image'
import { readWindowsClipboardImageFileAsPng } from './clipboard-windows-image-file'

/** Anti-DoS ceiling for paste event bytes. Above it, decoding is refused outright. */
const PASTE_EVENT_DECODE_MAX_BYTES = 64 * 1024 * 1024
/** Anti-DoS ceiling for decoded pixels. Above it, decoding is refused outright. */
const PASTE_EVENT_DECODE_MAX_PIXELS = 128 * 1024 * 1024

/** The native clipboard's image as PNG, or null when it holds none. */
export async function readClipboardImagePng(): Promise<Buffer | null> {
  const reader = clipboardFormatSnapshot()
  const source = await readClipboardImageSource(reader)
  if (!source) {
    return null
  }
  const image = await readClipboardNativeImage(reader)
  if (!image.isEmpty()) {
    return encodeClipboardNativeImagePng(image)
  }
  if (source.windowsFileFormats) {
    return readWindowsClipboardImageFileAsPng(source.windowsFileFormats, {
      createImageFromBuffer: (buffer) => nativeImage.createFromBuffer(buffer),
      openFile: (filePath) => open(filePath, 'r')
    })
  }
  return null
}

function assertPasteEventDecodeDimensionsWithinCeiling({ height, width }: ClipboardImageDimensions): void {
  const pixelCount = width * height
  if (
    !Number.isFinite(pixelCount) ||
    width <= 0 ||
    height <= 0 ||
    pixelCount > PASTE_EVENT_DECODE_MAX_PIXELS
  ) {
    throw new Error(CLIPBOARD_IMAGE_TOO_LARGE_ERROR)
  }
}

/**
 * The paste event's own picture, as PNG: sent when the native clipboard read finds none. Null when it holds no image.
 * Images above the normal clipboard caps but under the anti-DoS decode ceiling are decoded and downscaled
 * by encodeClipboardNativeImagePng, as readClipboardImagePng does. Payloads above the ceiling are refused.
 */
export async function pasteEventImagePng(bytes: unknown): Promise<Buffer | null> {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    return null
  }
  if (bytes.byteLength > PASTE_EVENT_DECODE_MAX_BYTES) {
    throw new Error(CLIPBOARD_IMAGE_TOO_LARGE_ERROR)
  }
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  // Header dimensions refuse an absurd image before it is decoded.
  const dimensions = readRasterImageDimensions(buffer)
  if (dimensions) {
    assertPasteEventDecodeDimensionsWithinCeiling(dimensions)
  }
  const image = nativeImage.createFromBuffer(buffer)
  if (image.isEmpty()) {
    return null
  }
  assertPasteEventDecodeDimensionsWithinCeiling(image.getSize())
  return encodeClipboardNativeImagePng(image)
}
