import { createHash } from 'node:crypto'
import { stat, realpath, type FileHandle } from 'node:fs/promises'
import type { RuntimeFileReadChunkResult } from '#shared/file-content/runtime-file-read'
import type {
  AttachmentTextChunk,
  AttachmentTextRequest
} from '#shared/attachment-text/attachment-text-source'
import { openLocalRegularFile, readFileHandleBytes } from './local-regular-file-read'

export async function readLocalFileRange(
  filePath: string,
  offset: number,
  length: number
): Promise<RuntimeFileReadChunkResult> {
  assertFileReadRange(offset, length)
  const { handle, stats } = await openLocalRegularFile(filePath)
  try {
    const page = await readFileHandleRange(handle, stats.size, offset, length)
    // Windows file IDs can exceed Number's precision. Use the same handle that supplied the bytes.
    const { dev, ino } =
      Number.isSafeInteger(stats.dev) && Number.isSafeInteger(stats.ino)
        ? stats
        : await handle.stat({ bigint: true })
    return {
      ...page,
      size: stats.size,
      mtime: stats.mtimeMs,
      ctime: stats.ctimeMs,
      ...(stats.ino !== 0 ? { fileIdentity: `${dev}:${ino}` } : {})
    }
  } finally {
    await handle.close()
  }
}

/** One page of an open file whose size the caller already checked. */
export async function readFileHandleRange(
  handle: FileHandle,
  size: number,
  offset: number,
  length: number
): Promise<RuntimeFileReadChunkResult> {
  assertFileReadRange(offset, length)
  const buffer = Buffer.alloc(Math.min(length, Math.max(0, size - offset)))
  const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset)
  return fileRangePage(buffer.subarray(0, bytesRead), offset, size)
}

/** The bytes at `offset` of a file of `size` bytes, as one page. */
export function fileRangePage(
  bytes: Buffer,
  offset: number,
  size: number
): RuntimeFileReadChunkResult {
  return {
    contentBase64: bytes.toString('base64'),
    bytesRead: bytes.byteLength,
    eof: offset + bytes.byteLength >= size
  }
}

export function assertFileReadRange(offset: number, length: number): void {
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(length) ||
    length < 1 ||
    length > 512 * 1024 ||
    offset > Number.MAX_SAFE_INTEGER - (length - 1)
  ) {
    throw new Error('Invalid file read range')
  }
}

/** Both path authorization and opening the file belong to the caller. */
export async function readSnapshotFileRange(
  handle: FileHandle,
  canonicalTarget: string,
  request: AttachmentTextRequest,
  maxBytes: number,
  readMimeType?: () => Promise<string>
): Promise<AttachmentTextChunk & { mimeType?: string }> {
  const snapshot = async () => {
    const [opened, current, canonical] = await Promise.all([
      handle.stat({ bigint: true }),
      stat(canonicalTarget, { bigint: true }),
      realpath(request.path)
    ])
    if (
      canonical !== canonicalTarget ||
      opened.dev !== current.dev ||
      opened.ino !== current.ino ||
      opened.size !== current.size ||
      opened.mtimeNs !== current.mtimeNs ||
      opened.ctimeNs !== current.ctimeNs
    ) {
      throw new Error('Attachment changed. Close it and try again.')
    }
    if (opened.size > BigInt(maxBytes)) {
      throw new Error('file_too_large')
    }
    return {
      size: Number(opened.size),
      snapshot: createHash('sha256')
        .update(
          [
            canonicalTarget,
            opened.dev,
            opened.ino,
            opened.size,
            opened.mtimeNs,
            opened.ctimeNs
          ].join(':')
        )
        .digest('hex')
    }
  }
  const before = await snapshot()
  if (request.expectedSnapshot && before.snapshot !== request.expectedSnapshot) {
    throw new Error('Attachment changed. Close it and try again.')
  }
  if (request.offset > before.size) {
    throw new Error('Attachment offset is beyond its end')
  }
  const mimeType = await readMimeType?.()
  const length = Math.min(request.length, before.size - request.offset)
  const bytes = await readFileHandleBytes(handle, request.offset, length)
  if ((await snapshot()).snapshot !== before.snapshot || bytes.length !== length) {
    throw new Error('Attachment changed. Close it and try again.')
  }
  return {
    ...before,
    ...(mimeType && { mimeType }),
    contentBase64: bytes.toString('base64'),
    bytesRead: bytes.length,
    eof: request.offset + bytes.length === before.size
  }
}
