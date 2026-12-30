import { readTranscriptLines } from '../../native-chat/transcript-streaming/transcript-stream-lines'
import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import {
  throwIfAiVaultScanCancelled,
  waitForAiVaultScan
} from '../scan-lifecycle/ai-vault-scan-cancellation'
import type { PrefixHasher } from '../transcripts/transcript-prefix-hasher'
import { openTranscriptReadStream } from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import {
  isZstdTranscriptPath,
  zstdTranscriptStream
} from '../../native-chat/transcript-streaming/transcript-zstd-decompression'
import {
  MAX_SESSION_TRANSCRIPT_RECORD_BYTES,
  type SkippedTranscriptRecord
} from '../transcripts/session-transcript-record-budget'

const sourceFailures = new WeakSet<object>()

export function noteTranscriptSourceFailure(error: unknown): void {
  if (typeof error === 'object' && error !== null) {
    sourceFailures.add(error)
  }
}

export function isTranscriptSourceFailure(error: unknown): boolean {
  return typeof error === 'object' && error !== null && sourceFailures.has(error)
}

const NEWLINE_BYTE = 0x0a
const CARRIAGE_RETURN_BYTE = 0x0d

type JsonlReadResult = {
  consumedThrough: number
  trailingPartialLine: string | null
  bytesRead: number
  skippedRecords: SkippedTranscriptRecord[]
  /** Hash of bytes [0, consumedThrough), present when the caller supplied one for [0, start). */
  prefixHash?: PrefixHasher
}

export type JsonlPrefixCheckpoints = {
  offsets: ReadonlySet<number>
  /** Called once the consumed prefix ends at an offset, before the next line is read. */
  reached: (offset: number, digest: string) => void
}

// Track byte offsets across whole records; oversized records are skipped without dropping the session.
export async function consumeCompleteJsonlLines(args: {
  path: string
  start: number
  /** Inclusive raw-file byte bound. An empty snapshot ends before the start offset. */
  end?: number
  onLine: (line: string) => void
  drain?: () => Promise<void>
  onBytesRead?: (bytes: number) => void
  onLineBytes?: (line: Buffer) => void
  /** Covers [0, start); extended through each complete line and returned for the new end. */
  prefixHash?: PrefixHasher | null
  prefixCheckpoints?: JsonlPrefixCheckpoints
  shouldStop?: () => boolean
  /** Concatenated standalone Zstd frames (DSH v4) can resume from a frame boundary byte offset. */
  allowCompressedFrameResume?: boolean
  signal?: AbortSignal
}): Promise<JsonlReadResult> {
  throwIfAiVaultScanCancelled(args.signal)
  if ((args.end !== undefined && args.end < args.start) || args.shouldStop?.()) {
    return {
      consumedThrough: args.start,
      trailingPartialLine: null,
      bytesRead: 0,
      skippedRecords: [],
      ...(args.prefixHash ? { prefixHash: args.prefixHash } : {})
    }
  }
  const hash = args.prefixHash ?? null
  // Set once hash has absorbed a partial tail, so it no longer ends at consumedThrough.
  let committedHash: PrefixHasher | null = null
  let consumedThrough = args.start
  let bytesRead = 0
  // A piece list avoids O(record^2) copying when one record spans many chunks.
  let remainderParts: Buffer[] = []
  let remainderLength = 0
  let stopped = false
  // Discard an oversized record through its newline while retaining its exact start offset.
  let discarding = false
  const skippedRecords: SkippedTranscriptRecord[] = []

  const compressed = isZstdTranscriptPath(args.path)
  if (compressed && args.start !== 0 && !args.allowCompressedFrameResume) {
    throw new Error(`compressed transcript cannot resume at byte ${args.start}: ${args.path}`)
  }
  let rawStream: ReturnType<typeof openTranscriptReadStream>
  let stream: ReturnType<typeof zstdTranscriptStream>
  try {
    rawStream = openTranscriptReadStream(
      args.path,
      {
        start: compressed && !args.allowCompressedFrameResume ? 0 : args.start,
        ...(args.end !== undefined ? { end: args.end } : {})
      },
      'scan',
      args.signal
    )
    rawStream.on('error', noteTranscriptSourceFailure)
    stream = compressed ? zstdTranscriptStream(rawStream) : rawStream
    if (stream !== rawStream) {
      stream.on('error', noteTranscriptSourceFailure)
    }
  } catch (error) {
    noteTranscriptSourceFailure(error)
    throw error
  }
  let chunkStart = args.start
  try {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      // Check per chunk so cancellation also interrupts giant records and releases the stream.
      throwIfAiVaultScanCancelled(args.signal)
      bytesRead += chunk.length
      args.onBytesRead?.(chunk.length)
      const chunkEnd = chunkStart + chunk.length
      let lineStart = 0
      let hashedThrough = 0
      let newlineIndex = chunk.indexOf(NEWLINE_BYTE, lineStart)
      while (newlineIndex !== -1) {
        const newlineOffset = chunkStart + newlineIndex
        const recordLength = newlineOffset - consumedThrough
        if (discarding || recordLength > MAX_SESSION_TRANSCRIPT_RECORD_BYTES) {
          skippedRecords.push({ byteOffset: consumedThrough, approximateBytes: recordLength })
          remainderParts = []
          remainderLength = 0
          discarding = false
        } else {
          let bytes = chunk
          let start = lineStart
          let end = newlineIndex
          if (remainderLength > 0) {
            bytes = Buffer.concat([...remainderParts, chunk.subarray(start, end)], recordLength)
            start = 0
            end = bytes.length
            remainderParts = []
            remainderLength = 0
          }
          if (end > start && bytes[end - 1] === CARRIAGE_RETURN_BYTE) {
            end--
          }
          if (args.onLineBytes) {
            args.onLineBytes(bytes.subarray(start, end))
          } else {
            args.onLine(bytes.toString('utf-8', start, end))
          }
        }
        consumedThrough = newlineOffset + 1
        lineStart = newlineIndex + 1
        if (hash) {
          hash.update(chunk.subarray(hashedThrough, lineStart))
          hashedThrough = lineStart
          committedHash = null
          if (args.prefixCheckpoints?.offsets.has(consumedThrough)) {
            args.prefixCheckpoints.reached(consumedThrough, hash.copy().digest('hex'))
          }
        }
        if (args.shouldStop?.()) {
          stopped = true
          break
        }
        newlineIndex = chunk.indexOf(NEWLINE_BYTE, lineStart)
      }
      if (hash && !stopped && hashedThrough < chunk.length) {
        committedHash ??= hash.copy()
        hash.update(chunk.subarray(hashedThrough))
      }
      if (stopped) {
        remainderParts = []
        remainderLength = 0
        break
      }
      if (lineStart < chunk.length && !discarding) {
        // Include carried prefixes when budgeting an unterminated record.
        if (chunkEnd - consumedThrough > MAX_SESSION_TRANSCRIPT_RECORD_BYTES) {
          remainderParts = []
          remainderLength = 0
          discarding = true
        } else {
          // Copy a partial tail so retaining it does not pin the whole chunk buffer.
          remainderParts.push(lineStart === 0 ? chunk : Buffer.from(chunk.subarray(lineStart)))
          remainderLength = chunkEnd - consumedThrough
        }
      }
      await waitForAiVaultScan(args.drain?.() ?? Promise.resolve(), args.signal)
      chunkStart = chunkEnd
    }
  } catch (error) {
    throwIfAiVaultScanCancelled(args.signal)
    throw error
  } finally {
    rawStream.off('error', noteTranscriptSourceFailure)
    if (stream !== rawStream) {
      stream.off('error', noteTranscriptSourceFailure)
    }
  }

  if (discarding) {
    // An unterminated oversized record can still grow; retain its start as the next resume offset.
    skippedRecords.push({
      byteOffset: consumedThrough,
      approximateBytes: chunkStart - consumedThrough
    })
  }

  return {
    consumedThrough,
    trailingPartialLine:
      remainderLength > 0
        ? (remainderParts.length === 1
            ? remainderParts[0]
            : Buffer.concat(remainderParts, remainderLength)
          ).toString('utf-8')
        : null,
    bytesRead,
    skippedRecords,
    ...(hash ? { prefixHash: committedHash ?? hash } : {})
  }
}

const STREAMING_LINE_YIELD_COUNT = 200
const STREAMING_LINE_YIELD_CHARS = 256 * 1024

export async function consumeStreamingSessionLines(args: {
  lines: AsyncIterable<string> | Iterable<string>
  onLine: (line: string) => void
  shouldStop?: () => boolean
  signal?: AbortSignal
}): Promise<void> {
  throwIfAiVaultScanCancelled(args.signal)
  if (args.shouldStop?.()) {
    return
  }
  let linesSinceYield = 0
  let charsSinceYield = 0
  for await (const line of args.lines) {
    throwIfAiVaultScanCancelled(args.signal)
    args.onLine(line)
    if (args.shouldStop?.()) {
      return
    }
    if (args.signal) {
      linesSinceYield++
      charsSinceYield += line.length
      if (
        linesSinceYield >= STREAMING_LINE_YIELD_COUNT ||
        charsSinceYield >= STREAMING_LINE_YIELD_CHARS
      ) {
        await yieldToEventLoop()
        throwIfAiVaultScanCancelled(args.signal)
        linesSinceYield = 0
        charsSinceYield = 0
      }
    }
  }
  throwIfAiVaultScanCancelled(args.signal)
}

type DestroyableStream = {
  destroy: () => void
  on: (event: string, listener: () => void) => unknown
}

export async function readStreamingSessionFile<T>(args: {
  stream: NodeJS.ReadableStream & DestroyableStream
  extraStream?: DestroyableStream
  signal?: AbortSignal
  read: (lines: AsyncIterable<string>) => Promise<T>
}): Promise<T> {
  let closed = false
  const close = (): void => {
    if (closed) {
      return
    }
    closed = true
    args.stream.on('error', () => {})
    if (args.extraStream && args.extraStream !== args.stream) {
      args.extraStream.on('error', () => {})
    }
    args.stream.destroy()
    if (args.extraStream && args.extraStream !== args.stream) {
      args.extraStream.destroy()
    }
  }
  args.signal?.addEventListener('abort', close, { once: true })
  try {
    throwIfAiVaultScanCancelled(args.signal)
    return await args.read(readTranscriptLines(args.stream))
  } catch (error) {
    throwIfAiVaultScanCancelled(args.signal)
    throw error
  } finally {
    args.signal?.removeEventListener('abort', close)
    close()
  }
}
