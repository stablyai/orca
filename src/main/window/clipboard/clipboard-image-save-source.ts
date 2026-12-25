import { nativeImage } from 'electron'
import { open } from 'node:fs/promises'
import {
  assertClipboardImageByteLengthWithinLimit,
  assertClipboardImageDimensionsWithinLimit
} from '../../../shared/clipboard/clipboard-image'
import { readRasterImageDimensions } from '../../../shared/file-preview/raster-image-dimensions'
import { encodeClipboardNativeImagePng } from './clipboard-image-png-encode'
import { clipboardFormatSnapshot } from './clipboard-formats'
import { noteClipboardRead } from './clipboard-slow-source'
import { readClipboardImageSource } from './clipboard-image-source'
import { readClipboardNativeImage } from './clipboard-native-image'
import { readWindowsClipboardImageFileAsPng } from './clipboard-windows-image-file'

/** The native clipboard's image as PNG, or null when it holds none. */
export async function readClipboardImagePng(): Promise<Buffer | null> {
  const reader = clipboardFormatSnapshot()
  const source = await readClipboardImageSource(reader)
  // With a file URL, Electron can hide image/png but still expose the decoder’s raw Apple PNG type.
  if (!source && process.platform !== 'darwin') {
    return null
  }
  const imageReadAt = performance.now()
  const image = await readClipboardNativeImage(reader)
  noteClipboardRead(imageReadAt)
  if (!image.isEmpty()) {
    return encodeClipboardNativeImagePng(image)
  }
  if (source?.windowsFileFormats) {
    return readWindowsClipboardImageFileAsPng(source.windowsFileFormats, {
      createImageFromBuffer: (buffer) => nativeImage.createFromBuffer(buffer),
      openFile: (filePath) => open(filePath, 'r')
    })
  }
  return null
}

/** The paste event's own picture, as PNG. Null when no usable image was sent, so the native clipboard is read instead. */
export async function pasteEventImagePng(bytes: unknown): Promise<Buffer | null> {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    return null
  }
  assertClipboardImageByteLengthWithinLimit(bytes.byteLength)
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  // Header dimensions refuse an oversized image before it is decoded.
  const dimensions = readRasterImageDimensions(buffer)
  if (dimensions) {
    assertClipboardImageDimensionsWithinLimit(dimensions)
  }
  const image = nativeImage.createFromBuffer(buffer)
  if (image.isEmpty()) {
    return null
  }
  assertClipboardImageDimensionsWithinLimit(image.getSize())
  return encodeClipboardNativeImagePng(image)
}
