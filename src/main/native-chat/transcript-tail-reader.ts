import type {
  NativeChatMessage,
  NativeChatTurnLifecycle
} from '../../shared/native-chat/native-chat-types'
import {
  nativeChatLineDecoderForAgent,
  type NativeChatLineDecoder
} from './transcript-decoding/transcript-line-decoder-for-agent'
import { transcriptFallbackId } from './transcript-streaming/transcript-fallback-id'
import { inTranscriptFileOrder } from './transcript-streaming/transcript-file-order'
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

/** Opt-in: scan at most `bytes` back from the end, line-end search included, and decode every
 *  complete record in that window whole, however large. A record longer than the window becomes
 *  the placeholder at its own place. */
export type TranscriptScanWindow = {
  bytes: number
  placeholder: (fallbackId: string, bytes: number) => NativeChatMessage
  /** The scan ends inside a record longer than the window whose text ends at this offset, so the
   *  partial line before the scan end is its start. */
  insideRecordEnd?: number
}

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
  onDecodedLine?: (
    line: string,
    fallbackId: string,
    offset: number,
    message: NativeChatMessage | null
  ) => void,
  scanWindow?: TranscriptScanWindow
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
  const floor = scanWindow === undefined ? 0 : Math.max(0, end - scanWindow.bytes)
  const scanned = (oldestLineStart: number | null) =>
    scanWindow === undefined ? {} : { scan: { end, floor, oldestLineStart } }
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
  const newestFirst: { message: NativeChatMessage; offset: number }[] = []
  try {
    signal?.throwIfAborted()
    const consumedTo = includeTrailingLine
      ? end
      : await findLastCompleteLineEnd(handle, filePath, end, signal, floor)
    // The record starts at the window's last line end; at `floor` it starts further back.
    const insideRecordEnd = scanWindow?.insideRecordEnd
    if (
      scanWindow &&
      insideRecordEnd !== undefined &&
      limit > 0 &&
      (consumedTo > floor || floor === 0)
    ) {
      oversizedRecordCount++
      newestFirst.push({
        message: scanWindow.placeholder(
          transcriptFallbackId(filePath, consumedTo),
          insideRecordEnd - consumedTo
        ),
        offset: consumedTo
      })
    }
    if (consumedTo === 0) {
      return newestFirst.length > 0
        ? { ...nothing, ...ordered(), oversizedRecordCount, ...scanned(0) }
        : { ...nothing, ...scanned(0) }
    }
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
      const buffer = Buffer.allocUnsafe(cursor - start)
      const { bytesRead } = await readTranscriptFile(
        handle,
        filePath,
        buffer,
        0,
        buffer.length,
        start,
        'exact',
        signal
      )
      signal?.throwIfAborted()
      // Short reads mean shrink; never stitch non-adjacent bytes into a record.
      if (bytesRead < buffer.length) {
        break
      }
      if (!boundaryCaptured && onConsumedBoundary) {
        onConsumedBoundary(extendTranscriptBoundary(buffer, finalBoundaryByte))
        boundaryCaptured = true
      }
      let segmentEnd = bytesRead
      for (let index = bytesRead - 1; index >= 0 && newestFirst.length <= limit; index--) {
        if (buffer[index] !== 0x0a) {
          continue
        }
        retainPart(buffer.subarray(index + 1, segmentEnd))
        endLine(start + index + 1)
        resetLine()
        oldestLineStart = start + index + 1
        segmentEnd = index
      }
      if (segmentEnd > 0) {
        retainPart(buffer.subarray(0, segmentEnd))
      }
      cursor = start
    }
    if (cursor === 0 && lineParts.length > 0 && newestFirst.length <= limit) {
      endLine(0)
    }
    // A line crossing the floor stays whole for a scan that starts lower.
    if (cursor === 0) {
      oldestLineStart = 0
    }
    return {
      ...ordered(),
      ...(lifecycle ? { lifecycle } : {}),
      consumedTo,
      ...(malformedRecordCount > 0 ? { malformedRecordCount } : {}),
      ...(oversizedRecordCount > 0 ? { oversizedRecordCount } : {}),
      ...scanned(oldestLineStart)
    }
  } finally {
    await closeTranscriptHandle(handle, filePath)
  }

  function ordered() {
    let latest = Number.NEGATIVE_INFINITY
    const chronological = newestFirst.toReversed().map((entry) => {
      const next = inTranscriptFileOrder(
        entry.message,
        latest,
        sourceOrder ? entry.offset : undefined
      )
      latest = next.latest
      return { message: next.message, offset: entry.offset }
    })
    // slice(-0) returns everything; non-positive limits must explicitly select nothing.
    const selected = limit > 0 ? chronological.slice(Math.max(0, chronological.length - limit)) : []
    return {
      messages: selected.map((entry) => entry.message),
      messageOffsets: selected.map((entry) => entry.offset),
      hasMore: limit > 0 && chronological.length > limit,
      beforeOffset: selected[0]?.offset ?? end,
      ...(Number.isFinite(latest) ? { latestTimestamp: latest } : {})
    }
  }

  function endLine(lineOffset: number): void {
    if (!lineOversized) {
      decodeLine(retainedLine(), lineOffset)
    }
  }

  function retainPart(part: Buffer): void {
    lineBytes += part.length
    if (lineOversized) {
      return
    }
    // A windowed read keeps an oversized record's bytes; the window bounds them.
    if (lineBytes > MAX_NATIVE_CHAT_TRANSCRIPT_RECORD_BYTES && !scanWindow) {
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

  function retainedLine(): string {
    // Positional reads own their buffers; only split records require a reverse-order join.
    const bytes = lineParts.length === 1 ? lineParts[0] : Buffer.concat(lineParts.toReversed())
    const line = bytes.toString('utf8')
    return line.endsWith('\r') ? line.slice(0, -1) : line
  }

  function decodeLine(line: string, lineOffset: number): void {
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
    const message = decode(line, fallbackId)
    onDecodedLine?.(line, fallbackId, lineOffset, message)
    if (message) {
      newestFirst.push({ message, offset: lineOffset })
    }
  }
}
