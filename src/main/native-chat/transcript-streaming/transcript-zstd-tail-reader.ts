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
const MAX_CACHE_BYTES = 16 * 1024 * 1024
const DEFAULT_MAX_RECORD_BYTES = 2 * 1024 * 1024

type DecodedScan = {
  entries: { message: NativeChatMessage; offset: number }[]
  fileSize: number
  latest: number
  malformed: number
  oversized: number
  lifecycleLine?: [string, string]
}
const tailCache = new Map<
  string,
  DecodedScan & {
    decode: NativeChatLineDecoder
    decodeLifecycle: ((line: string, id: string) => unknown) | null | undefined
    maxRecordBytes: number
  }
>()
const setCache = (key: string, value: NonNullable<ReturnType<typeof tailCache.get>>) => {
  tailCache.delete(key)
  tailCache.set(key, value)
  if (tailCache.size > 2) {
    tailCache.delete(tailCache.keys().next().value!)
  }
}

function slicePage<L>(
  scan: DecodedScan,
  limit: number,
  endOffset: number | undefined,
  hasEarlier: boolean,
  lifecycle: L | undefined,
  includeOffsets = false
) {
  const cut = endOffset === undefined ? -1 : scan.entries.findIndex((e) => e.offset >= endOffset)
  const end = cut === -1 ? scan.entries.length : cut
  const start = limit > 0 ? Math.max(0, end - limit) : end
  const selected = scan.entries.slice(start, end)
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

export async function readZstdNativeChatTranscriptTailFile<L = NativeChatTurnLifecycle>(
  filePath: string,
  limit: number,
  decode: NativeChatLineDecoder,
  opts: {
    includeTrailingLine?: boolean
    endOffset?: number
    decodeLifecycle?: ((line: string, id: string) => L | null) | null
    signal?: AbortSignal
    onConsumedBoundary?: (boundary: Buffer) => void
    sourceOrder?: boolean
    onDecodedLine?: (
      line: string,
      id: string,
      offset: number,
      msg: NativeChatMessage | null
    ) => void
    maxDecompressedBytes?: number
    maxRecordBytes?: number
  } = {}
): Promise<ReturnType<typeof slicePage<L>>> {
  const { endOffset, decodeLifecycle, signal, onConsumedBoundary, onDecodedLine } = opts
  const [includeTrailing, sourceOrder] = [
    opts.includeTrailingLine ?? false,
    opts.sourceOrder ?? false
  ]
  const maxBytes = opts.maxDecompressedBytes ?? MAX_ZSTD_TRANSCRIPT_DECOMPRESSED_BYTES
  const maxRecordBytes = opts.maxRecordBytes ?? DEFAULT_MAX_RECORD_BYTES
  const { size: fileSize, mtimeMs } = await transcriptFileStat(filePath, 'exact', signal)
  signal?.throwIfAborted()
  if (fileSize === 0) {
    return { messages: [], consumedTo: 0, hasMore: false, beforeOffset: 0 }
  }
  if (onConsumedBoundary) {
    const len = Math.min(fileSize, 64)
    const slice = await readTranscriptSlice(filePath, fileSize - len, len, 'exact', signal)
    onConsumedBoundary(slice)
    signal?.throwIfAborted()
  }
  const key = `${filePath}\0${fileSize}\0${mtimeMs}\0${Number(includeTrailing)}\0${Number(sourceOrder)}`
  const canCache = !onDecodedLine && maxBytes >= MAX_CACHE_BYTES
  const hit = canCache ? tailCache.get(key) : undefined
  if (
    hit?.decode === decode &&
    hit.decodeLifecycle === decodeLifecycle &&
    hit.maxRecordBytes === maxRecordBytes
  ) {
    setCache(key, hit)
    const lc =
      endOffset === undefined && hit.lifecycleLine && decodeLifecycle
        ? (decodeLifecycle(...hit.lifecycleLine) ?? undefined)
        : undefined
    return slicePage(hit, limit, endOffset, false, lc)
  }
  const raw = openTranscriptReadStream(filePath, {}, 'exact', signal)
  const stream = zstdTranscriptStream(raw, maxBytes)
  let entries: DecodedScan['entries'] = []
  const observed: [string, string, number, NativeChatMessage | null][] = []
  const cap = Math.max(limit + 1, 1)
  let caching = canCache && endOffset === undefined
  let [hasEarlier, malformed, oversized, lineOffset, latest] = [false, 0, 0, 0, -Infinity]
  let lifecycle: L | undefined
  let lifecycleLine: [string, string] | undefined
  try {
    const lines = splitTranscriptStreamLines(stream, maxRecordBytes, () => OVERSIZED_SENTINEL)
    for await (const rawLine of lines) {
      signal?.throwIfAborted()
      const offset = lineOffset
      lineOffset += rawLine.byteLength
      if (caching && lineOffset > MAX_CACHE_BYTES) {
        caching = false
        hasEarlier = limit > 0 && entries.length > cap
        entries = limit > 0 ? entries.slice(-cap) : []
      }
      if (!rawLine.terminated && !includeTrailing) {
        continue
      }
      if (endOffset !== undefined && offset >= endOffset) {
        break
      }
      if (rawLine.line === OVERSIZED_SENTINEL) {
        oversized++
        continue
      }
      const line = rawLine.line.replace(/\r$/, '')
      if (!line) {
        continue
      }
      try {
        JSON.parse(line)
      } catch {
        malformed++
        continue
      }
      const id = transcriptFallbackId(filePath, offset)
      const nextLc = decodeLifecycle?.(line, id)
      if (nextLc) {
        lifecycle = nextLc
        lifecycleLine = [line, id]
      }
      const message = decode(line, id)
      if (message && (caching || limit > 0)) {
        const ordered = inTranscriptFileOrder(message, latest, sourceOrder ? offset : undefined)
        latest = ordered.latest
        entries.push({ message: ordered.message, offset })
        if (!caching && entries.length > cap * 2) {
          hasEarlier = true
          entries = entries.slice(-cap)
          const floor = entries[0]?.offset ?? offset
          const keep = onDecodedLine ? observed.findIndex((i) => i[2] >= floor) : 0
          if (keep > 0) {
            observed.splice(0, keep)
          }
        }
      }
      if (onDecodedLine) {
        observed.push([line, id, offset, message])
      }
    }
  } finally {
    stream.destroy()
    raw.destroy()
  }
  const scan: DecodedScan = { entries, fileSize, latest, malformed, oversized, lifecycleLine }
  if (caching) {
    setCache(key, { ...scan, decode, decodeLifecycle, maxRecordBytes })
  } else if (onDecodedLine) {
    observed.toReversed().forEach((item) => onDecodedLine(...item))
  }
  const pageEnd = caching ? endOffset : undefined
  return slicePage(scan, limit, pageEnd, hasEarlier, lifecycle, Boolean(onDecodedLine))
}
