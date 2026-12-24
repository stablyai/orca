import { readOpenCodeNativeChatTranscriptTail } from './transcript-history/opencode/transcript-opencode'
import { isENOENT } from '../filesystem/local-file-io/filesystem-path-containment'
import type { AgentType } from '../../shared/agent-status/contracts/agent-status-types'
import type {
  NativeChatMessage,
  NativeChatTurnLifecycle
} from '../../shared/native-chat/native-chat-types'
import { resolveNativeChatTranscriptAgent } from '../../shared/native-chat/native-chat-agent-support'
import { resolveSessionFilePath, type ResolveSessionFileOptions } from './session-file-resolver'
import { nativeChatLineDecoderForAgent } from './transcript-decoding/transcript-line-decoder-for-agent'
import {
  nativeChatDecodedMessages,
  type NativeChatDecodedLineObserver,
  type NativeChatLineDecoder
} from './transcript-decoding/transcript-decoded-line'
import { lineGroupPageStart } from './transcript-decoding/transcript-line-groups'
import {
  drainHeldTranscriptMessages,
  transcriptFallbackId,
  transcriptMessageEntry
} from './transcript-streaming/transcript-fallback-id'
import { orderTailTranscriptEntries } from './transcript-streaming/transcript-tail-chronological'
import { extendTranscriptBoundary } from './transcript-watching/transcript-file-version'
import { nativeChatTurnLifecycleDecoderForAgent } from './transcript-decoding/transcript-turn-lifecycle'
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
import { wslTranscriptFsRefusal } from './transcript-filesystem/wsl-transcript-fs-error'
import { isZstdTranscriptPath } from './transcript-streaming/transcript-zstd-decompression'
import { readZstdNativeChatTranscriptTailFile } from './transcript-streaming/transcript-zstd-tail-reader'
import { HOST_COPY } from '../../shared/host-copy/host-copy'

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
  onDecodedLine?: NativeChatDecodedLineObserver
): Promise<{
  messages: NativeChatMessage[]
  lifecycle?: L
  messageOffsets?: number[]
  consumedTo: number
  hasMore: boolean
  beforeOffset: number
  latestTimestamp?: number
  malformedRecordCount?: number
  oversizedRecordCount?: number
}> {
  signal?.throwIfAborted()
  if (isZstdTranscriptPath(filePath)) {
    return readZstdNativeChatTranscriptTailFile(filePath, limit, decode, {
      includeTrailingLine,
      endOffset,
      decodeLifecycle,
      signal,
      onConsumedBoundary,
      sourceOrder,
      onDecodedLine
    })
  }
  const end = Math.min(
    (await transcriptFileStat(filePath, 'exact', signal)).size,
    endOffset ?? Number.MAX_SAFE_INTEGER
  )
  signal?.throwIfAborted()
  if (end === 0) {
    return { messages: [], consumedTo: 0, hasMore: false, beforeOffset: 0 }
  }
  const handle = await openTranscriptFile(filePath, 'exact', signal)
  const lineParts: Buffer[] = []
  let lineBytes = 0,
    lineOversized = false
  let lifecycle: L | undefined
  let malformedRecordCount = 0,
    oversizedRecordCount = 0
  let ignoreNextMalformedRecord = false
  try {
    signal?.throwIfAborted()
    const consumedTo = includeTrailingLine
      ? end
      : await findLastCompleteLineEnd(handle, filePath, end, signal)
    if (consumedTo === 0) {
      return { messages: [], consumedTo: 0, hasMore: false, beforeOffset: 0 }
    }
    const newestFirst: { message: NativeChatMessage; offset: number }[] = []
    const finalByte = await readTranscriptByteAt(handle, filePath, consumedTo - 1, signal)
    if (finalByte === null) {
      return { messages: [], consumedTo: 0, hasMore: false, beforeOffset: 0 }
    }
    ignoreNextMalformedRecord = finalByte !== 0x0a
    let cursor = consumedTo - (finalByte === 0x0a ? 1 : 0)
    const finalBoundaryByte = finalByte === 0x0a ? Buffer.from([finalByte]) : Buffer.alloc(0)
    let boundaryCaptured = false
    if (cursor === 0) {
      onConsumedBoundary?.(finalBoundaryByte)
    }
    while (cursor > 0 && newestFirst.length <= limit) {
      signal?.throwIfAborted()
      const start = Math.max(0, cursor - TAIL_CHUNK_BYTES)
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
        if (lineBytes === 0 && size <= MAX_NATIVE_CHAT_TRANSCRIPT_RECORD_BYTES) {
          decodeLine(start + index + 1, newestFirst, buf.toString('utf8', index + 1, segmentEnd))
        } else {
          retainPart(buf.subarray(index + 1, segmentEnd))
          if (!lineOversized) {
            decodeLine(start + index + 1, newestFirst)
          }
        }
        lineParts.length = 0
        lineBytes = 0
        lineOversized = false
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
    // Reverse decoders may hold a completion pending its assistant row; drain held messages.
    newestFirst.push(...drainHeldTranscriptMessages(decode, filePath, cursor))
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
      ...(onDecodedLine ? { messageOffsets: selected.map((entry) => entry.offset) } : {}),
      ...(lifecycle ? { lifecycle } : {}),
      consumedTo,
      hasMore: limit > 0 && (selectedStart > 0 || hasUnreadEarlier),
      beforeOffset: selected[0]?.offset ?? end,
      ...(Number.isFinite(latest) ? { latestTimestamp: latest } : {}),
      ...(malformedRecordCount > 0 ? { malformedRecordCount } : {}),
      ...(oversizedRecordCount > 0 ? { oversizedRecordCount } : {})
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
      if (!ignoreNextMalformedRecord) {
        malformedRecordCount++
      }
      ignoreNextMalformedRecord = false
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
      messages.push(transcriptMessageEntry(message, lineOffset))
    }
  }
}

export async function readNativeChatTranscriptTail(
  args: ResolveSessionFileOptions & {
    agent: AgentType
    sessionId: string
    transcriptPath?: string
    filePath?: string
    limit: number
    beforeOffset?: number
    sourceOrder?: boolean
  },
  signal?: AbortSignal
): Promise<
  | {
      messages: NativeChatMessage[]
      lifecycle?: NativeChatTurnLifecycle
      hasMore: boolean
      beforeOffset: number
    }
  | { error: string; notFound?: true }
> {
  if (resolveNativeChatTranscriptAgent(args.agent) === 'opencode') {
    return readOpenCodeNativeChatTranscriptTail(
      { ...args, agent: args.agent === 'zcode' ? 'zcode' : undefined },
      {},
      signal
    )
  }
  const decode = nativeChatLineDecoderForAgent(args.agent, 'reverse')
  const decodeLifecycle = nativeChatTurnLifecycleDecoderForAgent(args.agent)
  if (!decode) {
    return { error: HOST_COPY.transcriptUnavailable }
  }
  let filePath: string | null
  try {
    const opts = { ...args, includeCompressedCodex: args.includeCompressedCodex ?? true }
    filePath =
      args.filePath ?? (await resolveSessionFilePath(args.agent, args.sessionId, opts, signal))
  } catch (error) {
    signal?.throwIfAborted()
    // Gate refusal is unavailable, never proof of a missing transcript.
    return { error: wslTranscriptFsRefusal(error).message }
  }
  signal?.throwIfAborted()
  // Session IDs can arrive before the first flush; missing paths stay retryable.
  if (!filePath) {
    return { error: HOST_COPY.transcriptUnavailable, notFound: true }
  }
  try {
    const result = await readNativeChatTranscriptTailFile(
      filePath,
      args.limit,
      decode,
      true,
      args.beforeOffset,
      decodeLifecycle,
      signal,
      undefined,
      args.sourceOrder
    )
    signal?.throwIfAborted()
    return {
      messages: result.messages,
      // Historical pages cannot rewind live lifecycle; only the current tail describes present turn state.
      ...(args.beforeOffset === undefined && result.lifecycle
        ? { lifecycle: result.lifecycle }
        : {}),
      hasMore: result.hasMore,
      beforeOffset: result.beforeOffset
    }
  } catch (error) {
    signal?.throwIfAborted()
    const message = error instanceof Error ? error.message : String(error)
    return isENOENT(error) ? { error: message, notFound: true } : { error: message }
  }
}
