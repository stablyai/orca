import type {
  NativeChatMessage,
  NativeChatTurnLifecycle
} from '../../../shared/native-chat/native-chat-types'
import type { NativeChatLineDecoder } from '../transcript-decoding/transcript-line-decoder-for-agent'
import {
  openTranscriptReadStream,
  readTranscriptSlice,
  transcriptFileStat
} from '../transcript-filesystem/wsl-transcript-fs-access'
import { transcriptFallbackId } from './transcript-fallback-id'
import { inTranscriptFileOrder } from './transcript-file-order'
import { splitTranscriptStreamLines } from './transcript-stream-lines'
import {
  MAX_ZSTD_TRANSCRIPT_DECOMPRESSED_BYTES,
  zstdTranscriptStream
} from './transcript-zstd-decompression'

const OVERSIZED_SENTINEL = '\0__orca_oversized_zstd__'
const BOUNDARY_BYTES = 64
const MAX_CACHE_ENTRIES = 2
const MAX_CACHE_ENTRY_BYTES = 16 * 1024 * 1024

export type NativeChatTranscriptTailPage<L = NativeChatTurnLifecycle> = {
  messages: NativeChatMessage[]
  lifecycle?: L
  messageOffsets?: number[]
  consumedTo: number
  hasMore: boolean
  beforeOffset: number
  latestTimestamp?: number
  malformedRecordCount?: number
  oversizedRecordCount?: number
}

type DecodedScan = {
  entries: { message: NativeChatMessage; offset: number }[]
  fileSize: number
  latest: number
  malformed: number
  oversized: number
  lifecycleLine?: [string, string]
}
type CachedTranscript = DecodedScan & {
  decode: NativeChatLineDecoder
  decodeLifecycle: ((line: string, id: string) => unknown) | null | undefined
  maxRecordBytes: number
}

const tailCache = new Map<string, CachedTranscript>()

function slicePage<L>(
  scan: DecodedScan,
  limit: number,
  endOffset: number | undefined,
  hasEarlier: boolean,
  lifecycle: L | undefined,
  includeOffsets = false
): NativeChatTranscriptTailPage<L> {
  const cut = endOffset === undefined ? -1 : scan.entries.findIndex((e) => e.offset >= endOffset)
  const end = cut === -1 ? scan.entries.length : cut
  const start = limit > 0 ? Math.max(0, end - limit) : end
  const selected = limit > 0 ? scan.entries.slice(start, end) : []
  return {
    messages: selected.map((e) => e.message),
    ...(includeOffsets ? { messageOffsets: selected.map((e) => e.offset) } : {}),
    ...(lifecycle ? { lifecycle } : {}),
    consumedTo: scan.fileSize,
    hasMore: limit > 0 && (hasEarlier || start > 0),
    beforeOffset: selected[0]?.offset ?? endOffset ?? 0,
    ...(Number.isFinite(scan.latest) ? { latestTimestamp: scan.latest } : {}),
    ...(scan.malformed > 0 ? { malformedRecordCount: scan.malformed } : {}),
    ...(scan.oversized > 0 ? { oversizedRecordCount: scan.oversized } : {})
  }
}

export async function readZstdNativeChatTranscriptTailFile<L = NativeChatTurnLifecycle>(args: {
  filePath: string
  limit: number
  decode: NativeChatLineDecoder
  maxRecordBytes: number
  includeTrailingLine?: boolean
  maxDecompressedBytes?: number
  endOffset?: number
  decodeLifecycle?: ((line: string, id: string) => L | null) | null
  signal?: AbortSignal
  onConsumedBoundary?: (boundary: Buffer) => void
  sourceOrder?: boolean
  onDecodedLine?: (line: string, id: string, offset: number, msg: NativeChatMessage | null) => void
}): Promise<NativeChatTranscriptTailPage<L>> {
  const includeTrailing = args.includeTrailingLine ?? false
  const maxDecompressed = args.maxDecompressedBytes ?? MAX_ZSTD_TRANSCRIPT_DECOMPRESSED_BYTES
  const sourceOrder = args.sourceOrder ?? false
  const { size: fileSize, mtimeMs } = await transcriptFileStat(args.filePath, 'exact', args.signal)
  args.signal?.throwIfAborted()
  if (fileSize === 0) {
    return { messages: [], consumedTo: 0, hasMore: false, beforeOffset: 0 }
  }
  if (args.onConsumedBoundary) {
    const len = Math.min(fileSize, BOUNDARY_BYTES)
    args.onConsumedBoundary(
      await readTranscriptSlice(args.filePath, fileSize - len, len, 'exact', args.signal)
    )
    args.signal?.throwIfAborted()
  }
  const key = `${args.filePath}\0${fileSize}\0${mtimeMs}\0${Number(includeTrailing)}\0${Number(sourceOrder)}`
  const canCache = !args.onDecodedLine && maxDecompressed >= MAX_CACHE_ENTRY_BYTES
  const hit = canCache ? tailCache.get(key) : undefined
  if (
    hit?.decode === args.decode &&
    hit.decodeLifecycle === args.decodeLifecycle &&
    hit.maxRecordBytes === args.maxRecordBytes
  ) {
    tailCache.delete(key)
    tailCache.set(key, hit)
    const lc =
      args.endOffset === undefined && hit.lifecycleLine && args.decodeLifecycle
        ? (args.decodeLifecycle(...hit.lifecycleLine) ?? undefined)
        : undefined
    return slicePage(hit, args.limit, args.endOffset, false, lc)
  }
  const raw = openTranscriptReadStream(args.filePath, {}, 'exact', args.signal)
  const stream = zstdTranscriptStream(raw, maxDecompressed)
  let caching = canCache && args.endOffset === undefined
  let entries: DecodedScan['entries'] = []
  const observed: [string, string, number, NativeChatMessage | null][] = []
  const cap = Math.max(args.limit + 1, 1)
  let hasEarlier = false
  let malformed = 0
  let oversized = 0
  let lineOffset = 0
  let latest = Number.NEGATIVE_INFINITY
  let lifecycle: L | undefined
  let lifecycleLine: [string, string] | undefined
  try {
    for await (const rawLine of splitTranscriptStreamLines(
      stream,
      args.maxRecordBytes,
      () => OVERSIZED_SENTINEL
    )) {
      args.signal?.throwIfAborted()
      const offset = lineOffset
      lineOffset += rawLine.byteLength
      if (caching && lineOffset > MAX_CACHE_ENTRY_BYTES) {
        caching = false
        hasEarlier = args.limit > 0 && entries.length > cap
        entries = args.limit > 0 ? entries.slice(-cap) : []
      }
      if (!rawLine.terminated && !includeTrailing) {
        continue
      }
      if (args.endOffset !== undefined && offset >= args.endOffset) {
        break
      }
      if (rawLine.line === OVERSIZED_SENTINEL) {
        oversized++
        continue
      }
      const line = rawLine.line.endsWith('\r') ? rawLine.line.slice(0, -1) : rawLine.line
      if (!line) {
        continue
      }
      try {
        JSON.parse(line)
      } catch {
        malformed++
        continue
      }
      const id = transcriptFallbackId(args.filePath, offset)
      const nextLc = args.decodeLifecycle?.(line, id)
      if (nextLc) {
        lifecycle = nextLc
        lifecycleLine = [line, id]
      }
      const message = args.decode(line, id)
      if (message && (caching || args.limit > 0)) {
        const ordered = inTranscriptFileOrder(message, latest, sourceOrder ? offset : undefined)
        latest = ordered.latest
        entries.push({ message: ordered.message, offset })
        if (!caching && entries.length > cap * 2) {
          hasEarlier = true
          entries = entries.slice(-cap)
          const floor = entries[0]?.offset ?? offset
          const keep = args.onDecodedLine ? observed.findIndex((i) => i[2] >= floor) : 0
          if (keep > 0) {
            observed.splice(0, keep)
          }
        }
      }
      if (args.onDecodedLine) {
        observed.push([line, id, offset, message])
      }
    }
  } finally {
    stream.destroy()
    raw.destroy()
  }
  const scan: DecodedScan = { entries, fileSize, latest, malformed, oversized, lifecycleLine }
  if (caching) {
    tailCache.delete(key)
    tailCache.set(key, {
      ...scan,
      decode: args.decode,
      decodeLifecycle: args.decodeLifecycle,
      maxRecordBytes: args.maxRecordBytes
    })
    if (tailCache.size > MAX_CACHE_ENTRIES) {
      tailCache.delete(tailCache.keys().next().value!)
    }
  } else if (args.onDecodedLine) {
    observed.toReversed().forEach((item) => args.onDecodedLine!(...item))
  }
  return slicePage(
    scan,
    args.limit,
    caching ? args.endOffset : undefined,
    hasEarlier,
    lifecycle,
    Boolean(args.onDecodedLine)
  )
}
