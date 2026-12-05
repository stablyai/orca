import { nativeImage, type NativeImage } from 'electron'
import { open } from 'node:fs/promises'
import type { ClipboardFormatReader } from './clipboard-formats'
import { encodeClipboardNativeImagePng } from './clipboard-image-png-encode'
import { readClipboardImageSource } from './clipboard-image-source'
import { readWindowsClipboardImageFileAsPng } from './clipboard-windows-image-file'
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

function decodeClipboardImageBytes(bytes: unknown): NativeImage | null {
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

export async function readClipboardPastePng(
  reader: ClipboardFormatReader,
  eventImageBytes: unknown
): Promise<Buffer | null> {
  if (eventImageBytes !== undefined) {
    const captured = decodeClipboardImageBytes(eventImageBytes)
    // Let chat discard the event preview before it retries against a possibly different clipboard.
    return captured && encodeClipboardNativeImagePng(captured)
  }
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
