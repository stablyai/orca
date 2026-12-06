import { nativeImage } from 'electron'
import { open } from 'node:fs/promises'
import { encodeClipboardNativeImagePng } from './clipboard-image-png-encode'
import { clipboardFormatSnapshot } from './clipboard-formats'
import { readClipboardImageSource } from './clipboard-image-source'
import { decodeClipboardImageBytes, readClipboardNativeImage } from './clipboard-native-image'
import { readWindowsClipboardImageFileAsPng } from './clipboard-windows-image-file'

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

/** Decode a captured PNG. Null lets chat clear the preview before retrying the native clipboard. */
export async function pasteEventImagePng(bytes: unknown): Promise<Buffer | null> {
  const image = decodeClipboardImageBytes(bytes)
  return image && encodeClipboardNativeImagePng(image)
}
