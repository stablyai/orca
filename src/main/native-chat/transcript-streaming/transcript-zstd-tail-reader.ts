import type {
  NativeChatMessage,
  NativeChatTurnLifecycle
} from '#shared/native-chat/native-chat-types'
import {
  nativeChatDecodedMessages,
  type NativeChatDecodedLine,
  type NativeChatLineDecoder
} from '../transcript-decoding/transcript-decoded-line'
import {
  openTranscriptReadStream,
  readTranscriptSlice,
  transcriptFileStat
} from '../transcript-filesystem/wsl-transcript-fs-access'
import { lineGroupPageStart, lineGroupStart } from '../transcript-decoding/transcript-line-groups'
import { transcriptFallbackId } from './transcript-fallback-id'
import { inTranscriptFileOrder } from './transcript-file-order'
import { splitTranscriptStreamLines } from './transcript-stream-lines'
import {
  MAX_ZSTD_TRANSCRIPT_DECOMPRESSED_BYTES,
  zstdTranscriptStream
} from './transcript-zstd-decompression'

const OVERSIZED_SENTINEL = '\0__orca_oversized_zstd__'
const [MAX_CACHE_BYTES, DEFAULT_MAX_RECORD_BYTES] = [16 * 1024 * 1024, 2 * 1024 * 1024]
const TAIL_CACHE_IDLE_TTL_MS = 3 * 60_000

const monotonicNow = (): number => performance.now()

type DecodedScan = {
  entries: { message: NativeChatMessage; offset: number }[]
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
  /** Undefined when the full file was scanned; otherwise the exclusive byte offset covered from byte 0. */
  coveredEndOffset?: number
  lastAccessedAt: number
}
const tailCache = new Map<string, CachedScan>()
let tailCacheEvictTimer: ReturnType<typeof setTimeout> | null = null

function clearTailCacheTimer(): void {
  if (tailCacheEvictTimer !== null) {
    clearTimeout(tailCacheEvictTimer)
    tailCacheEvictTimer = null
  }
}

function pruneIdleTailCache(now = monotonicNow()): void {
  clearTailCacheTimer()
  let nextExpiry = Number.POSITIVE_INFINITY
  for (const [key, entry] of tailCache) {
    const expiresAt = entry.lastAccessedAt + TAIL_CACHE_IDLE_TTL_MS
    if (expiresAt <= now) {
      tailCache.delete(key)
    } else if (expiresAt < nextExpiry) {
      nextExpiry = expiresAt
    }
  }
  if (nextExpiry < Number.POSITIVE_INFINITY) {
    tailCacheEvictTimer = setTimeout(() => pruneIdleTailCache(), Math.max(1, nextExpiry - now))
    tailCacheEvictTimer.unref?.()
  }
}

const setCache = (key: string, value: Omit<CachedScan, 'lastAccessedAt'>) => {
  const now = monotonicNow()
  pruneIdleTailCache(now)
  tailCache.delete(key)
  tailCache.set(key, { ...value, lastAccessedAt: now })
  if (tailCache.size > 2) {
    tailCache.delete(tailCache.keys().next().value!)
  }
  pruneIdleTailCache(now)
}

function coversRequest(scan: CachedScan, endOffset: number | undefined): boolean {
  return (
    scan.coveredEndOffset === undefined ||
    (endOffset !== undefined && endOffset <= scan.coveredEndOffset)
  )
}

/** Keeps the page's line groups whole so the cursor cannot skip siblings. */
function entriesForPage(
  entries: DecodedScan['entries'],
  limit: number,
  cap: number
): DecodedScan['entries'] {
  return limit > 0
    ? entries.slice(
        lineGroupPageStart(
          entries.map((e) => e.offset),
          cap
        )
      )
    : []
}

function isJson(line: string): boolean {
  try {
    JSON.parse(line)
    return true
  } catch {
    return false
  }
}

type ObservedLine = [string, string, number, NativeChatDecodedLine]

function dropObservedBefore(observed: ObservedLine[], floor: number): void {
  const keep = observed.findIndex((i) => i[2] >= floor)
  if (keep > 0) {
    observed.splice(0, keep)
  }
}

/** Adds one line's messages and returns the latest timestamp seen so far. */
function appendMessages(
  entries: DecodedScan['entries'],
  messages: readonly NativeChatMessage[],
  offset: number,
  latest: number,
  sourceOrder: boolean
): number {
  for (const [index, message] of messages.entries()) {
    const ordered = inTranscriptFileOrder(
      message,
      latest,
      sourceOrder ? offset : undefined,
      sourceOrder ? index : undefined
    )
    latest = ordered.latest
    entries.push({ message: ordered.message, offset })
  }
  return latest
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
  let start = limit > 0 ? Math.max(0, end - limit) : end
  // A page never splits one line's messages, so a cursor at the line offset cannot skip siblings.
  while (
    start > 0 &&
    start < scan.entries.length &&
    scan.entries[start - 1].offset === scan.entries[start].offset
  ) {
    start--
  }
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
    onDecodedLine?: (l: string, id: string, off: number, m: NativeChatDecodedLine) => void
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
  if (canCache) {
    pruneIdleTailCache()
  }
  const hit = canCache ? tailCache.get(key) : undefined
  if (
    hit !== undefined &&
    coversRequest(hit, endOffset) &&
    hit.decode === decode &&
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
  const observed: ObservedLine[] = []
  const cap = Math.max(limit + 1, 1)
  // Cache both full scans and decoded [0, endOffset) prefixes so idle offset paging never rescans from byte 0.
  let caching = canCache
  let [hasEarlier, malformed, oversized, lineOffset, latest] = [false, 0, 0, 0, -Infinity]
  let lifecycle: L | undefined
  let lifecycleLine: [string, string] | undefined
  try {
    const lines = splitTranscriptStreamLines(stream, maxRecordBytes, () => OVERSIZED_SENTINEL)
    for await (const rawLine of lines) {
      signal?.throwIfAborted()
      const offset = lineOffset
      if (endOffset !== undefined && offset >= endOffset) {
        break
      }
      lineOffset += rawLine.byteLength
      if (caching && lineOffset > MAX_CACHE_BYTES) {
        caching = false
        hasEarlier = limit > 0 && entries.length > cap
        entries = entriesForPage(entries, limit, cap)
      }
      if (!rawLine.terminated && !includeTrailing) {
        continue
      }
      if (rawLine.line === OVERSIZED_SENTINEL) {
        oversized++
        continue
      }
      const line = rawLine.line.replace(/\r$/, '')
      if (!line) {
        continue
      }
      if (!isJson(line)) {
        malformed++
        continue
      }
      const id = transcriptFallbackId(filePath, offset)
      const nextLc = decodeLifecycle?.(line, id)
      if (nextLc) {
        lifecycle = nextLc
        lifecycleLine = [line, id]
      }
      const decoded = decode(line, id)
      const messages = caching || limit > 0 ? nativeChatDecodedMessages(decoded) : []
      latest = appendMessages(entries, messages, offset, latest, sourceOrder)
      if (!caching && entries.length > cap * 2) {
        hasEarlier = true
        // Keep a line's messages together so the page cursor cannot skip siblings.
        const cut = lineGroupStart(
          entries.map((e) => e.offset),
          entries.length - cap
        )
        entries = entries.slice(cut)
        const floor = entries[0]?.offset ?? offset
        if (onDecodedLine) {
          dropObservedBefore(observed, floor)
        }
      }
      if (onDecodedLine) {
        observed.push([line, id, offset, decoded])
      }
    }
  } finally {
    stream.destroy()
    raw.destroy()
  }
  const scan = { entries, fileSize, latest, malformed, oversized, lifecycleLine, boundary }
  if (caching) {
    setCache(key, {
      ...scan,
      decode,
      decodeLifecycle,
      maxRecordBytes,
      ...(endOffset !== undefined ? { coveredEndOffset: endOffset } : {})
    })
  } else if (onDecodedLine) {
    observed.toReversed().forEach((item) => onDecodedLine(...item))
  }
  const pageEnd = caching ? endOffset : undefined
  return slicePage(scan, limit, pageEnd, hasEarlier, lifecycle, Boolean(onDecodedLine))
}
