import { open } from 'node:fs/promises'
import { nativeImage, type NativeImage } from 'electron'
import type { ClipboardFormatReader } from './clipboard-formats'
import {
  assertClipboardImageByteLengthWithinLimit,
  assertClipboardImageDimensionsWithinLimit
} from '../../../shared/clipboard/clipboard-image'
import { readRasterImageDimensions } from '../../../shared/file-preview/raster-image-dimensions'
import { encodeClipboardNativeImagePng } from './clipboard-image-png-encode'
import { readClipboardImageSource } from './clipboard-image-source'
import { readWindowsClipboardImageFileAsPng } from './clipboard-windows-image-file'
import { stripPngMetadata } from '../../bots/sharing/png-metadata-strip'

// Callers bound the byte length before reading or stripping the buffer.
function decodeClipboardImageBuffer(
  buffer: Buffer,
  dimensions = readRasterImageDimensions(buffer)
): NativeImage {
  if (dimensions) {
    assertClipboardImageDimensionsWithinLimit(dimensions)
  }
  const image = nativeImage.createFromBuffer(buffer)
  if (!image.isEmpty()) {
    assertClipboardImageDimensionsWithinLimit(image.getSize())
  }
  return image
}

/**
 * A paste event's PNG arrives as untrusted IPC data; only a bounded PNG reaches the decoder.
 * Null when absent or unusable, so a source app's malformed PNG still pastes from the clipboard.
 */
export function capturedClipboardImagePng(bytes: unknown): Buffer | null {
  if (bytes === undefined) {
    return null
  }
  if (!(bytes instanceof Uint8Array)) {
    throw new Error('Clipboard image must be binary data')
  }
  assertClipboardImageByteLengthWithinLimit(bytes.byteLength)
  // Keep only drawing chunks; skips an image-sized re-encode.
  const png = stripPngMetadata(bytes)
  // Unreadable dimensions could not be bounded before decoding.
  const dimensions = png && readRasterImageDimensions(png)
  if (!png || !dimensions || decodeClipboardImageBuffer(png, dimensions).isEmpty()) {
    return null
  }
  return png
}

export async function readClipboardNativeImage(
  clipboard: ClipboardFormatReader
): Promise<NativeImage> {
  const imageTypes = (await clipboard.availableFormats()).filter((type) =>
    type.startsWith('image/')
  )
  const formats = [
    ...new Set([
      'image/png',
      ...imageTypes,
      ...(process.platform === 'darwin' ? ['public.png', 'public.tiff'] : [])
    ])
  ]
  for (const format of formats) {
    const buffer = await clipboard.readBuffer(format, assertClipboardImageByteLengthWithinLimit)
    if (buffer.length === 0) {
      continue
    }
    const image = decodeClipboardImageBuffer(buffer)
    if (!image.isEmpty()) {
      return image
    }
  }
  return nativeImage.createEmpty()
}

/** The clipboard's picture as PNG, or null when it holds none. */
async function readClipboardImagePng(reader: ClipboardFormatReader): Promise<Buffer | null> {
  const source = await readClipboardImageSource(reader)
  if (!source) {
    return null
  }
  const image = await readClipboardNativeImage(reader)
  if (!image.isEmpty()) {
    return encodeClipboardNativeImagePng(image)
  }
  return source.windowsFileFormats
    ? readWindowsClipboardImageFileAsPng(source.windowsFileFormats, {
        createImageFromBuffer: (buffer) => nativeImage.createFromBuffer(buffer),
        openFile: (filePath) => open(filePath, 'r')
      })
    : null
}

/** The paste event's PNG, or the clipboard's when the event carried none or an unusable one. */
export async function readPasteImagePng(
  eventImageBytes: unknown,
  reader: ClipboardFormatReader
): Promise<Buffer | null> {
  return capturedClipboardImagePng(eventImageBytes) ?? readClipboardImagePng(reader)
}
