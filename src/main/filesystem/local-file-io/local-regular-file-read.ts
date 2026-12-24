import { constants, type Stats } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { openWithoutArchiveLock } from '../asar-transparent-fs'
import { isENOENT } from './filesystem-path-containment'
import { windowsFsPath } from '../../wsl/filesystem/wsl-unc-drive-fs-path'
import {
  IMAGE_SIGNATURE_BYTES,
  detectImageFileSignature,
  type ImageFileSignature
} from '../../../shared/file-content/image-file-signature'
import { formatFileSize } from '../../../shared/text/format-bytes'

export const NOT_A_REGULAR_FILE_MESSAGE = 'Not a regular file'

// O_NONBLOCK prevents FIFO-open hangs; regular files ignore it and Windows omits it.
export const LOCAL_READ_OPEN_FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0)
const LOCAL_WRITE_PROBE_FLAGS = constants.O_WRONLY | (constants.O_NONBLOCK ?? 0)
const READ_CHUNK_BYTES = 1024 * 1024

export class FileTooLargeError extends Error {}

export function fileTooLargeError(size: number, limit: number): Error {
  return new FileTooLargeError(
    `File too large: ${formatFileSize(size)} exceeds ${formatFileSize(limit)} limit`
  )
}

export function localFileIdentity(stats: { dev: number | bigint; ino: number | bigint }) {
  return stats.ino ? `${stats.dev}:${stats.ino}` : undefined
}

export async function openLocalRegularFile(
  filePath: string
): Promise<{ handle: FileHandle; stats: Stats }> {
  // A UNC drive-mount file opens only through its drive path. Reading a *.asar must not pin it
  // open on Windows, or deleting it fails with EBUSY until Orca exits.
  const handle = await openWithoutArchiveLock(windowsFsPath(filePath), LOCAL_READ_OPEN_FLAGS)
  try {
    const stats = await handle.stat()
    if (!stats.isFile()) {
      throw new Error(NOT_A_REGULAR_FILE_MESSAGE)
    }
    return { handle, stats }
  } catch (error) {
    await handle.close()
    throw error
  }
}

/** Size from fstat is a hint; bounded chunks handle growth and false sizes without exceeding the cap. */
export async function readLocalFileBounded(
  handle: FileHandle,
  limit: number,
  expectedSize = 0
): Promise<Buffer> {
  const chunks: Buffer[] = []
  let total = 0
  let nextChunkBytes = Math.max(0, Math.min(expectedSize, limit)) + 1
  while (true) {
    const chunk = Buffer.allocUnsafe(Math.min(nextChunkBytes, limit + 1 - total))
    const { bytesRead } = await handle.read(chunk, 0, chunk.length, total)
    if (bytesRead === 0) {
      return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, total)
    }
    chunks.push(chunk.subarray(0, bytesRead))
    total += bytesRead
    if (total > limit) {
      throw fileTooLargeError(total, limit)
    }
    // Confirm EOF after short reads without allocating another full-size chunk.
    nextChunkBytes = bytesRead < chunk.length ? 1 : READ_CHUNK_BYTES
  }
}

type PositionalFileReader = {
  read(
    buffer: Buffer,
    offset: number,
    length: number,
    position: number
  ): Promise<{ bytesRead: number }>
}

/** Fills up to `length` bytes from `position`, continuing past short reads until EOF. */
export async function readFileHandleBytes(
  handle: PositionalFileReader,
  position: number,
  length: number
): Promise<Buffer> {
  const buffer = Buffer.alloc(length)
  let filled = 0
  while (filled < length) {
    const { bytesRead } = await handle.read(buffer, filled, length - filled, position + filled)
    if (bytesRead === 0) {
      break
    }
    filled += bytesRead
  }
  return buffer.subarray(0, filled)
}

export function readLocalFilePrefix(handle: PositionalFileReader, bytes: number): Promise<Buffer> {
  return readFileHandleBytes(handle, 0, bytes)
}

export async function readImageFileSignature(
  handle: FileHandle
): Promise<ImageFileSignature | null> {
  return detectImageFileSignature(await readLocalFilePrefix(handle, IMAGE_SIGNATURE_BYTES))
}

export async function openLocalWriteTarget(filePath: string): Promise<FileHandle | undefined> {
  let handle: FileHandle
  try {
    handle = await open(windowsFsPath(filePath), LOCAL_WRITE_PROBE_FLAGS)
  } catch (error) {
    if (isENOENT(error)) {
      return
    }
    throw error
  }
  try {
    if (!(await handle.stat()).isFile()) {
      throw new Error(NOT_A_REGULAR_FILE_MESSAGE)
    }
    return handle
  } catch (error) {
    await handle.close()
    throw error
  }
}

export async function assertLocalWriteTargetIsRegularFile(filePath: string): Promise<void> {
  const handle = await openLocalWriteTarget(filePath)
  await handle?.close()
}
