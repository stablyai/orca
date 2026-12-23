import { win32 } from 'node:path'
import { clipboardFilePathsFromUriList } from './clipboard-file-urls'
import type { FileHandle } from 'node:fs/promises'
import type { NativeImage } from 'electron'
import {
  assertClipboardImageByteLengthWithinLimit,
  assertClipboardImageDimensionsWithinLimit
} from '../../../shared/clipboard/clipboard-image'
import { readRasterImageDimensions } from '../../../shared/file-preview/raster-image-dimensions'
import { encodeClipboardNativeImagePng } from './clipboard-image-png-encode'

type ClipboardImageFileHandle = Pick<FileHandle, 'close' | 'read' | 'stat'>

type WindowsClipboardImageFileDeps = {
  createImageFromBuffer: (buffer: Buffer) => NativeImage
  openFile: (filePath: string) => Promise<ClipboardImageFileHandle>
}

export type WindowsClipboardFileFormats = {
  uriList?: Buffer
  fileNameW: Buffer
  shellIdListArray: Buffer
}

const FILE_NAME_W_MAX_BYTES = 64 * 1024
const FILE_READ_MAX_CALLS = 1024
const IMAGE_FILE_EXTENSION_SET = new Set(['.jpeg', '.jpg', '.png'])

function isOrdinaryUncShare(share: string | undefined): boolean {
  return typeof share === 'string' && share.toLowerCase() !== 'pipe'
}

export function isFullyQualifiedWindowsPath(filePath: string): boolean {
  if (/^[A-Za-z]:[\\/]/.test(filePath)) {
    return true
  }
  if (/^\\\\\?\\[A-Za-z]:\\/.test(filePath)) {
    return true
  }
  const extendedUnc = /^\\\\\?\\UNC\\[^\\/]+\\([^\\/]+)(?:\\|$)/i.exec(filePath)
  if (extendedUnc) {
    return isOrdinaryUncShare(extendedUnc[1])
  }
  const unc = /^[/\\]{2}(?![?.][/\\])[^/\\]+[/\\]([^/\\]+)(?:[/\\]|$)/.exec(filePath)
  return isOrdinaryUncShare(unc?.[1])
}

function decodeFileNameW(value: Buffer): string | null {
  if (
    value.byteLength < 2 ||
    value.byteLength > FILE_NAME_W_MAX_BYTES ||
    value.byteLength % 2 !== 0 ||
    value.readUInt16LE(value.byteLength - 2) !== 0
  ) {
    return null
  }

  let end = value.byteLength - 2
  while (end >= 2 && value.readUInt16LE(end - 2) === 0) {
    end -= 2
  }
  const filePath = value.subarray(0, end).toString('utf16le')
  if (!filePath || filePath.includes('\0') || !isFullyQualifiedWindowsPath(filePath)) {
    return null
  }
  return filePath
}

function hasAtMostOneShellItem(value: Buffer): boolean {
  if (value.byteLength === 0) {
    return true
  }
  // Explorer FileNameW lists only the first path; require single-item CIDA.
  return value.byteLength >= 12 && value.readUInt32LE(0) === 1
}

/** The one file Explorer copied; null when it copied none or several. */
export function readWindowsCopiedFilePath({
  uriList,
  fileNameW,
  shellIdListArray
}: WindowsClipboardFileFormats): string | null {
  const paths = uriList?.length ? readUriListPaths(uriList) : []
  if (paths.length > 0) {
    return paths.length === 1 && isFullyQualifiedWindowsPath(paths[0]) ? paths[0] : null
  }
  // An unreadable URI list falls back to Explorer's legacy formats.
  return hasAtMostOneShellItem(shellIdListArray) ? decodeFileNameW(fileNameW) : null
}

function readUriListPaths(uriList: Buffer): string[] {
  try {
    return clipboardFilePathsFromUriList(uriList, 'win32')
  } catch {
    return []
  }
}

export function readWindowsCopiedImageFilePath(
  formats: WindowsClipboardFileFormats
): string | null {
  const filePath = readWindowsCopiedFilePath(formats)
  return filePath && IMAGE_FILE_EXTENSION_SET.has(win32.extname(filePath).toLowerCase())
    ? filePath
    : null
}

async function readStableFile(
  handle: ClipboardImageFileHandle,
  expectedSize: number
): Promise<Buffer | null> {
  const buffer = Buffer.alloc(expectedSize + 1)
  let bytesRead = 0
  let readCalls = 0
  while (bytesRead < buffer.byteLength && readCalls < FILE_READ_MAX_CALLS) {
    const result = await handle.read(buffer, bytesRead, buffer.byteLength - bytesRead, bytesRead)
    readCalls += 1
    if (result.bytesRead === 0) {
      break
    }
    bytesRead += result.bytesRead
  }
  return bytesRead === expectedSize ? buffer.subarray(0, bytesRead) : null
}

export async function readWindowsClipboardImageFileAsPng(
  formats: WindowsClipboardFileFormats,
  { createImageFromBuffer, openFile }: WindowsClipboardImageFileDeps
): Promise<Buffer | null> {
  const filePath = readWindowsCopiedImageFilePath(formats)
  if (!filePath) {
    return null
  }

  let handle: ClipboardImageFileHandle
  try {
    // Validate and read through one handle so path replacement cannot swap the file.
    handle = await openFile(filePath)
  } catch {
    return null
  }

  let source: Buffer | null = null
  try {
    let file: Awaited<ReturnType<ClipboardImageFileHandle['stat']>>
    try {
      file = await handle.stat()
    } catch {
      return null
    }
    if (!file.isFile() || !Number.isSafeInteger(file.size) || file.size < 0) {
      return null
    }
    assertClipboardImageByteLengthWithinLimit(file.size)
    try {
      source = await readStableFile(handle, file.size)
    } catch {
      return null
    }
  } finally {
    await handle.close().catch(() => {})
  }
  if (!source) {
    return null
  }
  const encodedDimensions = readRasterImageDimensions(source)
  if (!encodedDimensions) {
    return null
  }
  // Check encoded dimensions before NativeImage allocates a pixel bomb.
  assertClipboardImageDimensionsWithinLimit(encodedDimensions)

  let image: NativeImage
  try {
    image = createImageFromBuffer(source)
  } catch {
    return null
  }
  if (image.isEmpty()) {
    return null
  }
  assertClipboardImageDimensionsWithinLimit(image.getSize())
  return encodeClipboardNativeImagePng(image)
}
