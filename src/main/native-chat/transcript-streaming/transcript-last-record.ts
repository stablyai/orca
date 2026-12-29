import { createReadStream } from 'node:fs'
import { open } from 'node:fs/promises'
import {
  isZstdTranscriptPath,
  readZstdTranscriptSlice,
  zstdTranscriptStream
} from './transcript-zstd-decompression'

const CHUNK_BYTES = 256 * 1024
const MAX_SCAN_BYTES = 16 * 1024 * 1024
// Archived rollouts measured up to 32 MB unpacked; a larger one is not held in memory.
const MAX_UNPACKED_BYTES = 64 * 1024 * 1024
const NEWLINE = 0x0a

/** What `read` makes of the last JSONL record it knows; null when it knows none near the end. */
export function readLastTranscriptRecord<T>(
  filePath: string,
  read: (line: Buffer) => T | null
): Promise<T | null> {
  return isZstdTranscriptPath(filePath)
    ? readLastArchivedRecord(filePath, read)
    : readLastPlainRecord(filePath, read)
}

/** Reads whole records back from the end of the file. */
async function readLastPlainRecord<T>(
  filePath: string,
  read: (line: Buffer) => T | null
): Promise<T | null> {
  const handle = await open(filePath, 'r')
  try {
    const { size } = await handle.stat()
    // Pieces of the record that straddles chunk boundaries, oldest first; joined once it is whole.
    let pieces: Buffer[] = []
    for (let end = size; end > 0 && size - end < MAX_SCAN_BYTES; end -= CHUNK_BYTES) {
      const start = Math.max(0, end - CHUNK_BYTES)
      const chunk = Buffer.alloc(end - start)
      await handle.read(chunk, 0, chunk.length, start)
      // Long API blobs hold nothing to read, so keep going back until a record with it appears.
      let lineEnd = chunk.length
      for (let index = chunk.length - 1; index >= 0; index -= 1) {
        if (chunk[index] !== NEWLINE) {
          continue
        }
        const head = chunk.subarray(index + 1, lineEnd)
        const value = read(pieces.length > 0 ? Buffer.concat([head, ...pieces]) : head)
        if (value !== null) {
          return value
        }
        pieces = []
        lineEnd = index
      }
      pieces.unshift(chunk.subarray(0, lineEnd))
      if (start === 0) {
        return read(Buffer.concat(pieces))
      }
    }
    return null
  } finally {
    await handle.close()
  }
}

/** `.jsonl.zst` can't be read from its end, so it is unpacked whole and read back from there. */
async function readLastArchivedRecord<T>(
  filePath: string,
  read: (line: Buffer) => T | null
): Promise<T | null> {
  const raw = createReadStream(filePath)
  const unpacked = zstdTranscriptStream(raw)
  try {
    const text = await readZstdTranscriptSlice(unpacked, MAX_UNPACKED_BYTES + 1)
    if (text.length > MAX_UNPACKED_BYTES) {
      return null
    }
    for (let end = text.length; end > 0;) {
      const start = text.lastIndexOf(NEWLINE, end - 1) + 1
      const value = read(text.subarray(start, end))
      if (value !== null) {
        return value
      }
      end = start - 1
    }
    return null
  } finally {
    unpacked.destroy()
    raw.destroy()
  }
}
