import { nativeImage, type NativeImage } from 'electron'
import type { ClipboardFormatReader } from './clipboard-formats'
import { detectImageFileSignature } from '../../../shared/file-content/image-file-signature'
import {
  assertClipboardImageByteLengthWithinLimit,
  assertClipboardImageDimensionsWithinLimit
} from '../../../shared/clipboard/clipboard-image'
import {
  readPngHeaderDimensions,
  readRasterImageDimensions
} from '../../../shared/file-preview/raster-image-dimensions'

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

export function decodeClipboardImageBytes(bytes: unknown): NativeImage | null {
  if (!(bytes instanceof Uint8Array)) {
    throw new Error('Clipboard image must be binary data')
  }
  assertClipboardImageByteLengthWithinLimit(bytes.byteLength)
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (detectImageFileSignature(buffer)?.mimeType !== 'image/png') {
    throw new Error('Clipboard image must be PNG')
  }
  const dimensions = readPngHeaderDimensions(buffer)
  if (!dimensions) {
    return null
  }
  const image = decodeClipboardImageBuffer(buffer, dimensions)
  return image.isEmpty() ? null : image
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
    assertClipboardImageByteLengthWithinLimit(buffer.length)
    const image = decodeClipboardImageBuffer(buffer)
    if (!image.isEmpty()) {
      return image
    }
  }
  return nativeImage.createEmpty()
}
