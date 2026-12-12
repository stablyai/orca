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
import {
  decodeTranscriptRecord,
  inTranscriptFileOrder,
  transcriptPageRows,
  type TranscriptPageRecord
} from './transcript-file-order'
import { splitTranscriptStreamLines } from './transcript-stream-lines'
import {
  MAX_ZSTD_TRANSCRIPT_DECOMPRESSED_BYTES,
  zstdTranscriptStream
} from './transcript-zstd-decompression'

const OVERSIZED_SENTINEL = '\0__orca_oversized_zstd__'
const [MAX_CACHE_BYTES, DEFAULT_MAX_RECORD_BYTES] = [16 * 1024 * 1024, 2 * 1024 * 1024]

type DecodedScan = {
  entries: TranscriptPageRecord[]
  fileSize: number
  latest: number
  malformed: number
  oversized: number
  lifecycleLine?: [string, string]
  boundary?: string
}
type CachedScan = DecodedScan & {
  decode: NativeChatLineDecoder
  decodeLifecycle: unknown
  maxRecordBytes: number
}
const tailCache = new Map<string, CachedScan>()
const setCache = (key: string, value: CachedScan) => {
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
  const selected = scan.entries.slice(limit > 0 ? Math.max(0, end - limit) : end, end)
  return {
    ...transcriptPageRows(selected, includeOffsets),
    ...(lifecycle ? { lifecycle } : {}),
    consumedTo: scan.fileSize,
    hasMore: limit > 0 && (hasEarlier || end > limit),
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
    onDecodedLine?: (l: string, id: string, off: number, m: NativeChatMessage | null) => void
    maxDecompressedBytes?: number
    maxRecordBytes?: number
  } = {}
): Promise<ReturnType<typeof slicePage<L>>> {
  const { endOffset, decodeLifecycle, signal, onConsumedBoundary, onDecodedLine } = opts
  const includeTrailing = opts.includeTrailingLine ?? false
  const sourceOrder = opts.sourceOrder ?? false
  const maxBytes = opts.maxDecompressedBytes ?? MAX_ZSTD_TRANSCRIPT_DECOMPRESSED_BYTES
  const maxRecordBytes = opts.maxRecordBytes ?? DEFAULT_MAX_RECORD_BYTES
  const stats = await transcriptFileStat(filePath, 'exact', signal)
  const fileSize = stats.size
  signal?.throwIfAborted()
  if (fileSize === 0) {
    return { messages: [], consumedTo: 0, hasMore: false, beforeOffset: 0 }
  }
  let boundary: string | undefined
  if (onConsumedBoundary) {
    const len = Math.min(fileSize, 64)
    const slice = await readTranscriptSlice(filePath, fileSize - len, len, 'exact', signal)
    boundary = slice.toString('base64')
    onConsumedBoundary(slice)
    signal?.throwIfAborted()
  }
  const key = `${filePath}\0${stats.dev}:${stats.ino}\0${fileSize}\0${stats.mtimeMs}\0${stats.ctimeMs}\0${Number(includeTrailing)}\0${Number(sourceOrder)}`
  const canCache = !onDecodedLine && maxBytes >= MAX_CACHE_BYTES
  const hit = canCache ? tailCache.get(key) : undefined
  if (
    hit?.decode === decode &&
    hit.decodeLifecycle === decodeLifecycle &&
    hit.maxRecordBytes === maxRecordBytes &&
    (!boundary || !hit.boundary || hit.boundary === boundary)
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
      const { message, reasoning } = decodeTranscriptRecord(decode, line, id)
      if (message && (caching || limit > 0)) {
        const ordered = inTranscriptFileOrder(message, latest, sourceOrder ? offset : undefined)
        latest = ordered.latest
        entries.push({ message: ordered.message, reasoning, offset })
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
  const scan = { entries, fileSize, latest, malformed, oversized, lifecycleLine, boundary }
  if (caching) {
    setCache(key, { ...scan, decode, decodeLifecycle, maxRecordBytes })
  } else if (onDecodedLine) {
    observed.toReversed().forEach((item) => onDecodedLine(...item))
  }
  const pageEnd = caching ? endOffset : undefined
  return slicePage(scan, limit, pageEnd, hasEarlier, lifecycle, Boolean(onDecodedLine))
}
