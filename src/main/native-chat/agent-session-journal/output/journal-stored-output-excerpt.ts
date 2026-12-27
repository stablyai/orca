import { constants, zstdDecompressSync } from 'node:zlib'
import type Database from '../../../sqlite/sync-database'
import {
  sliceAtCodeUnitLimit,
  sliceTailAtCodeUnitLimit
} from '../../../../shared/text/surrogate-safe-text-slice'
import { FORMAT_ZSTD_JSON } from './journal-stored-output'
import { MAX_CONTINUATION_EXCERPTS, type JournalContinuationExcerpt } from '../journal-reads'

const ZSTD_WINDOW_LOG = 17
const MAX_ZSTD_BLOCK_BYTES = 1 << ZSTD_WINDOW_LOG
const ZSTD_BLOCK_HEADER_BYTES = 3
const ZSTD_CHECKSUM_BYTES = 4
// Storage version byte, maximum frame header, first block header and data, and checksum.
export const STORED_OUTPUT_EXCERPT_READ_BYTES =
  1 + 18 + ZSTD_BLOCK_HEADER_BYTES + MAX_ZSTD_BLOCK_BYTES + ZSTD_CHECKSUM_BYTES
const EXCERPT_EDGE_CHARS = 512
const JSON_PREFIX_BYTES = 1 + EXCERPT_EDGE_CHARS * 6
const JSON_STRING_PREFIX = /^"(?:[^"\\]|\\(?:["\\/bfnrt]|u[\da-f]{4}))*/i
const MAX_STORED_OUTPUT_EXCERPT_BLOB_BYTES = 2 * 1024 * 1024
const MAX_STORED_OUTPUT_EXCERPT_TOTAL_BLOB_BYTES = 2 * 1024 * 1024

export function readStoredOutputExcerpts(
  db: Database.Database,
  scope: readonly [sessionId: string, epoch: string],
  parts: readonly JournalContinuationExcerpt[]
): readonly (string | null)[] {
  const item = `FROM journal_items
    WHERE session_id=? AND epoch=? AND item_id=? AND revision=? AND hidden=0 AND kind=?`
  // SQLite reads the length from the record header, but substr materializes its whole BLOB input.
  const size = db.prepare(`SELECT octet_length(output_blob) AS blob_bytes ${item}`)
  const read = db.prepare(`SELECT substr(output_blob, 1, ?) AS prefix ${item}`)
  let remainingBytes = MAX_STORED_OUTPUT_EXCERPT_TOTAL_BLOB_BYTES
  return parts.slice(0, MAX_CONTINUATION_EXCERPTS).map(({ itemId, revision, field }) => {
    const key = [...scope, itemId, revision, field === 'patch' ? 'diff' : 'tool-call']
    const bytes = size.get(...key)?.blob_bytes
    if (
      typeof bytes !== 'number' ||
      bytes <= 0 ||
      bytes > MAX_STORED_OUTPUT_EXCERPT_BLOB_BYTES ||
      bytes > remainingBytes
    ) {
      return null
    }
    remainingBytes -= bytes
    const row = read.get(STORED_OUTPUT_EXCERPT_READ_BYTES, ...key)
    return row?.prefix instanceof Uint8Array ? decodeStoredOutputExcerpt(row.prefix) : null
  })
}

/** Read the first independent block of the saved frame. Later blocks can depend on earlier ones. */
export function decodeStoredOutputExcerpt(blob: Uint8Array): string | null {
  if (blob.length < 9 || blob[0] !== FORMAT_ZSTD_JSON) {
    return null
  }
  const frame = Buffer.from(blob.buffer, blob.byteOffset + 1, blob.byteLength - 1)
  const descriptor = frame[4]
  const singleSegment = (descriptor & 0x20) !== 0
  // Zstandard frame header descriptor encodes the optional window, dictionary ID and content size.
  const sizeFlag = descriptor >>> 6
  const sizeBytes = sizeFlag === 0 ? Number(singleSegment) : 1 << sizeFlag
  const dictionaryBytes = [0, 1, 2, 4][descriptor & 3]
  const headerEnd = 5 + Number(!singleSegment) + dictionaryBytes + sizeBytes
  if (headerEnd + ZSTD_BLOCK_HEADER_BYTES > frame.length) {
    return null
  }
  const header = frame.readUIntLE(headerEnd, ZSTD_BLOCK_HEADER_BYTES)
  const lastBlock = (header & 1) !== 0
  const blockType = (header >>> 1) & 3
  const blockSize = header >>> 3
  const end =
    headerEnd +
    ZSTD_BLOCK_HEADER_BYTES +
    (blockType === 1 ? 1 : blockSize) +
    (lastBlock && (descriptor & 4) !== 0 ? ZSTD_CHECKSUM_BYTES : 0)
  if (blockType === 3 || blockSize > MAX_ZSTD_BLOCK_BYTES || end > frame.length) {
    return null
  }
  try {
    const input = lastBlock ? frame.subarray(0, end) : firstBlockFrame(frame, headerEnd, end)
    const json = zstdDecompressSync(input, {
      maxOutputLength: MAX_ZSTD_BLOCK_BYTES,
      params: { [constants.ZSTD_d_windowLogMax]: ZSTD_WINDOW_LOG }
    })
    if (lastBlock) {
      const text: unknown = JSON.parse(json.toString('utf8'))
      if (typeof text !== 'string') {
        return null
      }
      return text.length <= EXCERPT_EDGE_CHARS * 2
        ? text
        : `${sliceAtCodeUnitLimit(text, EXCERPT_EDGE_CHARS)}\n…\n${sliceTailAtCodeUnitLimit(text, EXCERPT_EDGE_CHARS)}`
    }
    // Close the string after a complete JSON escape and ignore an incomplete UTF-8 character.
    const prefix = new TextDecoder().decode(json.subarray(0, JSON_PREFIX_BYTES), { stream: true })
    const literal = prefix.match(JSON_STRING_PREFIX)?.[0]
    if (!literal) {
      return null
    }
    const text: unknown = JSON.parse(`${literal}"`)
    return typeof text === 'string' ? `${sliceAtCodeUnitLimit(text, EXCERPT_EDGE_CHARS)}\n…` : null
  } catch {
    return null
  }
}

function firstBlockFrame(frame: Buffer, start: number, end: number): Buffer {
  // Wrap the independent block with a 128 KiB window, so the decoder does not reserve the whole frame's window.
  const block = frame.subarray(start, end)
  const framed = Buffer.allocUnsafe(6 + block.length)
  frame.copy(framed, 0, 0, 4)
  framed[4] = 0
  framed[5] = (ZSTD_WINDOW_LOG - 10) << 3
  block.copy(framed, 6)
  framed[6] |= 1
  return framed
}
