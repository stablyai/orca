import { open } from 'node:fs/promises'
import { nativeImage, type NativeImage } from 'electron'
import type { ClipboardFormatReader } from './clipboard-formats'
import {
  assertClipboardImageByteLengthWithinLimit,
  assertClipboardImageDimensionsWithinLimit
} from '../../../shared/clipboard/clipboard-image'
import { readRasterImageDimensions } from '../../../shared/file-preview/raster-image-dimensions'
import { detectImageFileSignature } from '../../../shared/file-content/image-file-signature'
import { encodeClipboardNativeImagePng } from './clipboard-image-png-encode'
import { readClipboardImageSource } from './clipboard-image-source'
import { readWindowsClipboardImageFileAsPng } from './clipboard-windows-image-file'

// Callers bound the byte length before reading the buffer.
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
 * A paste event's image arrives as untrusted IPC data; only a bounded PNG or JPEG reaches the decoder.
 * Null when absent or unusable, so a source app's malformed image still pastes from the clipboard.
 */
export async function capturedClipboardImagePng(bytes: unknown): Promise<Buffer | null> {
  if (bytes === undefined) {
    return null
  }
  if (!(bytes instanceof Uint8Array)) {
    throw new Error('Clipboard image must be binary data')
  }
  assertClipboardImageByteLengthWithinLimit(bytes.byteLength)
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const mimeType = detectImageFileSignature(buffer)?.mimeType
  // nativeImage decodes only PNG and JPEG; unreadable dimensions could not be bounded before decoding.
  const dimensions =
    mimeType === 'image/png' || mimeType === 'image/jpeg' ? readRasterImageDimensions(buffer) : null
  const image = dimensions ? decodeClipboardImageBuffer(buffer, dimensions) : null
  return image && !image.isEmpty() ? encodeClipboardNativeImagePng(image) : null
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
  return (await capturedClipboardImagePng(eventImageBytes)) ?? readClipboardImagePng(reader)
}
