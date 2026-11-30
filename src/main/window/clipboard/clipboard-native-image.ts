import { nativeImage, type NativeImage } from 'electron'
import type { ClipboardFormatReader } from './clipboard-formats'
import {
  assertClipboardImageByteLengthWithinLimit,
  assertClipboardImageDimensionsWithinLimit
} from '../../../shared/clipboard/clipboard-image'
import { readRasterImageDimensions } from '../../../shared/file-preview/raster-image-dimensions'

function decodeClipboardImageBuffer(buffer: Buffer): NativeImage {
  assertClipboardImageByteLengthWithinLimit(buffer.length)
  const dimensions = readRasterImageDimensions(buffer)
  if (dimensions) {
    assertClipboardImageDimensionsWithinLimit(dimensions)
  }
  const image = nativeImage.createFromBuffer(buffer)
  if (!image.isEmpty()) {
    assertClipboardImageDimensionsWithinLimit(image.getSize())
  }
  return image
}

export function decodeClipboardImageBytes(bytes?: Uint8Array): NativeImage | null {
  if (bytes === undefined) {
    return null
  }
  if (!(bytes instanceof Uint8Array)) {
    throw new Error('Clipboard image must be binary data')
  }
  assertClipboardImageByteLengthWithinLimit(bytes.byteLength)
  const image = decodeClipboardImageBuffer(Buffer.from(bytes))
  if (image.isEmpty()) {
    throw new Error('Clipboard image could not be decoded')
  }
  return image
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
