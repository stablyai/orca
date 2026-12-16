import type {
  NativeChatMessage,
  NativeChatTurnLifecycle
} from '../../shared/native-chat/native-chat-types'
import { nativeChatLineDecoderForAgent } from './transcript-decoding/transcript-line-decoder-for-agent'
import {
  nativeChatDecodedMessages,
  type NativeChatDecodedLineObserver,
  type NativeChatLineDecoder
} from './transcript-decoding/transcript-decoded-line'
import { lineGroupPageStart } from './transcript-decoding/transcript-line-groups'
import { transcriptFallbackId } from './transcript-streaming/transcript-fallback-id'
import { orderTailTranscriptEntries } from './transcript-streaming/transcript-tail-chronological'
import { extendTranscriptBoundary } from './transcript-watching/transcript-file-version'
import {
  findLastCompleteLineEnd,
  readTranscriptByteAt,
  TAIL_CHUNK_BYTES
} from './transcript-watching/transcript-tail-boundary'
import {
  closeTranscriptHandle,
  openTranscriptFile,
  readTranscriptFile,
  transcriptFileStat
} from './transcript-filesystem/wsl-transcript-fs-access'
import { isZstdTranscriptPath } from './transcript-streaming/transcript-zstd-decompression'
import { readZstdNativeChatTranscriptTailFile } from './transcript-streaming/transcript-zstd-tail-reader'

export const MAX_NATIVE_CHAT_TRANSCRIPT_RECORD_BYTES = 2 * 1024 * 1024

export { nativeChatLineDecoderForAgent, type NativeChatLineDecoder }

export async function readNativeChatTranscriptTailFile<L = NativeChatTurnLifecycle>(
  filePath: string,
  limit: number,
  decode: NativeChatLineDecoder,
  includeTrailingLine = false,
  endOffset?: number,
  decodeLifecycle?: ((line: string, fallbackId: string) => L | null) | null,
  signal?: AbortSignal,
  onConsumedBoundary?: (boundary: Buffer) => void,
  sourceOrder = false,
  onDecodedLine?: NativeChatDecodedLineObserver,
  /** Scan at most this many bytes back from the end, line-end search included. */
  scanWindowBytes?: number
): Promise<{
  messages: NativeChatMessage[]
  lifecycle?: L
  /** Each returned message's record start, in the same order. */
  messageOffsets: number[]
  consumedTo: number
  hasMore: boolean
  beforeOffset: number
  latestTimestamp?: number
  malformedRecordCount?: number
  oversizedRecordCount?: number
  /** A windowed scan's extent: its lowest offset, and the oldest line start it reached (0 at the
   *  file start; null when no line starts inside the window). */
  scan?: { end: number; floor: number; oldestLineStart: number | null }
}> {
  signal?.throwIfAborted()
  if (isZstdTranscriptPath(filePath)) {
    const page = await readZstdNativeChatTranscriptTailFile(filePath, limit, decode, {
      includeTrailingLine,
      endOffset,
      decodeLifecycle,
      signal,
      onConsumedBoundary,
      sourceOrder,
      onDecodedLine
    })
    return { ...page, messageOffsets: page.messageOffsets ?? [] }
  }
  const end = Math.min(
    (await transcriptFileStat(filePath, 'exact', signal)).size,
    endOffset ?? Number.MAX_SAFE_INTEGER
  )
  signal?.throwIfAborted()
  const floor = scanWindowBytes === undefined ? 0 : Math.max(0, end - scanWindowBytes)
  const scanned = (oldestLineStart: number | null) =>
    scanWindowBytes === undefined ? {} : { scan: { end, floor, oldestLineStart } }
  const nothing = {
    messages: [],
    messageOffsets: [],
    consumedTo: 0,
    hasMore: false,
    beforeOffset: 0
  }
  if (end === 0) {
    return { ...nothing, ...scanned(0) }
  }
  const handle = await openTranscriptFile(filePath, 'exact', signal)
  const lineParts: Buffer[] = []
  let lineBytes = 0
  let lineOversized = false
  let lifecycle: L | undefined
  let malformedRecordCount = 0
  let oversizedRecordCount = 0
  let ignoreNextMalformedRecord = false
  try {
    signal?.throwIfAborted()
    const consumedTo = includeTrailingLine
      ? end
      : await findLastCompleteLineEnd(handle, filePath, end, signal, floor)
    if (consumedTo === 0) {
      return { ...nothing, ...scanned(0) }
    }
    const newestFirst: { message: NativeChatMessage; offset: number }[] = []
    const finalByte = await readTranscriptByteAt(handle, filePath, consumedTo - 1, signal)
    if (finalByte === null) {
      return { ...nothing, ...scanned(null) }
    }
    ignoreNextMalformedRecord = finalByte !== 0x0a
    let cursor = consumedTo - (finalByte === 0x0a ? 1 : 0)
    const finalBoundaryByte = finalByte === 0x0a ? Buffer.from([finalByte]) : Buffer.alloc(0)
    let boundaryCaptured = false
    if (cursor === 0) {
      onConsumedBoundary?.(finalBoundaryByte)
    }
    let oldestLineStart: number | null = null
    while (cursor > floor && newestFirst.length <= limit) {
      signal?.throwIfAborted()
      const start = Math.max(floor, cursor - TAIL_CHUNK_BYTES)
      const buf = Buffer.allocUnsafe(cursor - start)
      const size = buf.length
      const chunk = await readTranscriptFile(handle, filePath, buf, 0, size, start, 'exact', signal)
      signal?.throwIfAborted()
      // Short reads mean shrink; never stitch non-adjacent bytes into a record.
      if (chunk.bytesRead < size) {
        break
      }
      if (!boundaryCaptured && onConsumedBoundary) {
        onConsumedBoundary(extendTranscriptBoundary(buf, finalBoundaryByte))
        boundaryCaptured = true
      }
      let segmentEnd = chunk.bytesRead
      while (segmentEnd > 0 && newestFirst.length <= limit) {
        const index = buf.lastIndexOf(0x0a, segmentEnd - 1)
        if (index === -1) {
          break
        }
        const offset = start + index + 1
        if (lineBytes === 0 && size <= MAX_NATIVE_CHAT_TRANSCRIPT_RECORD_BYTES) {
          decodeLine(offset, newestFirst, buf.toString('utf8', index + 1, segmentEnd))
        } else {
          retainPart(buf.subarray(index + 1, segmentEnd))
          if (!lineOversized) {
            decodeLine(offset, newestFirst)
          }
          resetLine()
        }
        oldestLineStart = offset
        segmentEnd = index
      }
      if (segmentEnd > 0) {
        retainPart(buf.subarray(0, segmentEnd))
      }
      cursor = start
    }
    let hasUnreadEarlier = cursor > 0
    if (cursor === 0 && lineParts.length > 0) {
      if (newestFirst.length <= limit) {
        decodeLine(0, newestFirst)
      } else {
        hasUnreadEarlier = true
      }
    }
    // A line crossing the floor stays whole for a scan that starts lower.
    if (cursor === 0) {
      oldestLineStart = 0
    }
    let latest: number
    let chronological: { message: NativeChatMessage; offset: number }[]
    ;({ chronological, latest } = orderTailTranscriptEntries(newestFirst, sourceOrder))
    // slice(-0) returns everything; non-positive limits must explicitly select nothing.
    // A page never splits one line's messages, so a cursor at the line offset cannot skip siblings.
    const selectedStart = lineGroupPageStart(
      chronological.map((e) => e.offset),
      limit
    )
    const selected = chronological.slice(selectedStart)
    return {
      messages: selected.map((entry) => entry.message),
      messageOffsets: selected.map((entry) => entry.offset),
      ...(lifecycle ? { lifecycle } : {}),
      consumedTo,
      hasMore: limit > 0 && (selectedStart > 0 || hasUnreadEarlier),
      beforeOffset: selected[0]?.offset ?? end,
      ...(Number.isFinite(latest) ? { latestTimestamp: latest } : {}),
      ...(malformedRecordCount > 0 ? { malformedRecordCount } : {}),
      ...(oversizedRecordCount > 0 ? { oversizedRecordCount } : {}),
      ...scanned(oldestLineStart)
    }
  } finally {
    await closeTranscriptHandle(handle, filePath)
  }

  function retainPart(part: Buffer): void {
    if (lineOversized) {
      return
    }
    lineBytes += part.length
    if (lineBytes > MAX_NATIVE_CHAT_TRANSCRIPT_RECORD_BYTES) {
      lineParts.length = 0
      lineOversized = true
      oversizedRecordCount++
      return
    }
    lineParts.push(part)
  }

  function resetLine(): void {
    lineParts.length = 0
    lineBytes = 0
    lineOversized = false
  }

  function decodeLine(
    lineOffset: number,
    messages: { message: NativeChatMessage; offset: number }[],
    inline?: string
  ): void {
    // Positional reads own their buffers; only split records require a reverse-order join.
    let line = inline
    if (line === undefined) {
      const bytes = lineParts.length === 1 ? lineParts[0] : Buffer.concat(lineParts.toReversed())
      line = bytes.toString('utf8')
    }
    if (line.endsWith('\r')) {
      line = line.slice(0, -1)
    }
    if (!line) {
      return
    }
    try {
      JSON.parse(line)
    } catch {
      if (ignoreNextMalformedRecord) {
        ignoreNextMalformedRecord = false
        return
      }
      malformedRecordCount++
      return
    }
    ignoreNextMalformedRecord = false
    const fallbackId = transcriptFallbackId(filePath, lineOffset)
    // Use provider lifecycle records from the same window; visible assistant text cannot prove completion.
    lifecycle ??= decodeLifecycle?.(line, fallbackId) ?? undefined
    const decoded = decode(line, fallbackId)
    onDecodedLine?.(line, fallbackId, lineOffset, decoded)
    // Newest first: a line's messages push last-to-first so the final reversal restores their order.
    for (const message of nativeChatDecodedMessages(decoded).toReversed()) {
      messages.push({ message, offset: lineOffset })
    }
  }
}
