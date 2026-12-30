import { open } from 'node:fs/promises'
import { LOCAL_READ_OPEN_FLAGS } from '../../filesystem/local-file-io/local-regular-file-read'
import {
  LOCAL_LOG_TAIL_CHUNK_BYTES,
  type LocalLogTailReadResult
} from '#shared/file-content/local-log-tail-types'

/** How many bytes before the offset are compared to spot a same-file rewrite. */
const TAIL_CHECK_BYTES = 64

export function localLogFileIdentity(stats: {
  dev: number
  ino: number
  birthtimeMs: number
}): string {
  // Inodes detect POSIX replacement; birthtime covers filesystems with unusable inode values.
  return `${stats.dev}:${stats.ino}:${stats.birthtimeMs}`
}

export async function readLocalLogTailRange(
  filePath: string,
  fromByteOffset: number,
  expectedIdentity?: string,
  expectedTail?: string
): Promise<LocalLogTailReadResult> {
  if (!Number.isSafeInteger(fromByteOffset) || fromByteOffset < 0) {
    throw new Error('Invalid local log tail byte offset')
  }

  const handle = await open(filePath, LOCAL_READ_OPEN_FLAGS)
  try {
    const initialStats = await handle.stat()
    if (!initialStats.isFile()) {
      throw new Error('Local log tail target is not a file')
    }
    const fileIdentity = localLogFileIdentity(initialStats)
    if (
      fromByteOffset > initialStats.size ||
      (expectedIdentity !== undefined && expectedIdentity !== fileIdentity)
    ) {
      return {
        contentBase64: '',
        nextByteOffset: 0,
        fileSize: initialStats.size,
        fileIdentity,
        hasMore: initialStats.size > 0,
        reset: true
      }
    }

    const bytesToRead = Math.min(LOCAL_LOG_TAIL_CHUNK_BYTES, initialStats.size - fromByteOffset)
    // Read the already-seen bytes with the new ones: a rewrite in place keeps the file identity.
    const seen = Math.min(TAIL_CHECK_BYTES, fromByteOffset)
    const buffer = Buffer.allocUnsafe(seen + bytesToRead)
    const { bytesRead: total } =
      buffer.length > 0
        ? await handle.read(buffer, 0, buffer.length, fromByteOffset - seen)
        : { bytesRead: 0 }
    const bytesRead = Math.max(0, total - seen)
    const nextByteOffset = fromByteOffset + bytesRead
    const finalStats = await handle.stat()
    const rewritten =
      expectedTail !== undefined && buffer.toString('base64', 0, seen) !== expectedTail

    // Concurrent truncation must not leave the next append offset beyond EOF.
    if (rewritten || nextByteOffset > finalStats.size) {
      return {
        contentBase64: '',
        nextByteOffset: 0,
        fileSize: finalStats.size,
        fileIdentity,
        hasMore: finalStats.size > 0,
        reset: true
      }
    }

    return {
      contentBase64: buffer.subarray(seen, seen + bytesRead).toString('base64'),
      tail: buffer.toString('base64', Math.max(0, total - TAIL_CHECK_BYTES), total),
      nextByteOffset,
      fileSize: finalStats.size,
      fileIdentity,
      hasMore: nextByteOffset < finalStats.size,
      reset: false
    }
  } finally {
    await handle.close()
  }
}
