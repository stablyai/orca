import { resolveNativeChatTranscriptAgent } from '../../shared/native-chat/native-chat-agent-support'
import { canReadHermesTranscriptHere, hermesTranscriptDeps } from './transcript-hermes'
import { BoundedMap } from '../../shared/collections/bounded-map'
import { readOpenCodeNativeChatTranscriptFull } from './transcript-history/opencode/transcript-opencode'
import type { AgentType } from '../../shared/agent-status/contracts/agent-status-types'
import {
  InFlightPromiseDedupe,
  stableInFlightKey
} from '../../shared/concurrency/in-flight-promise-dedupe'
import { resolveSessionFilePath } from './session-file-resolver'
import { readNativeChatTranscript, type ReadTranscriptResult } from './transcript-reader'
import { wslGatedStat } from './transcript-filesystem/wsl-transcript-fs-access'
import {
  isWslTranscriptFsRefusalMessage,
  WslTranscriptFsError,
  wslTranscriptFsRefusal
} from './transcript-filesystem/wsl-transcript-fs-error'
import { isZstdTranscriptPath } from './transcript-streaming/transcript-zstd-decompression'

// Share one unwindowed parse per resolved path across desktop and paired clients.
// Session IDs can resolve to different worktree files; connection keys would duplicate memory.

type CachedTranscript = {
  result: ReadTranscriptResult
  mtimeMs: number
  /** Disk bytes for freshness checks; compressed transcripts charge decoded memory separately. */
  bytes: number
  weightBytes: number
  readOrder: number
  lastHitAt: number
}

const cache = new Map<string, CachedTranscript>()
const inFlightReads = new InFlightPromiseDedupe<ReadTranscriptResult>()
let cacheEpoch = 0
let nextReadOrder = 0
// Preserves per-key read-order monotonicity across eviction without letting unrelated paths supersede each other.
const latestReadOrderByKey = new BoundedMap<string, number>({ maxEntries: 512 })
const activeReadsByKey = new Map<string, { count: number; maxWrittenOrder: number }>()
let idleEvictTimer: ReturnType<typeof setTimeout> | null = null

const MAX_CACHE_ENTRIES = 50
// Count alone permits gigabytes of full transcripts; also cap bytes while retaining the active entry.
const MAX_CACHE_BYTES = 48 * 1024 * 1024
// Evict idle transcripts (including oversized active ones) after 3 minutes with no hits.
const IDLE_TTL_MS = 3 * 60_000
let maxCacheBytes = MAX_CACHE_BYTES

function monotonicNow(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now()
}

function minReadOrderFor(key: string): number {
  return Math.max(
    activeReadsByKey.get(key)?.maxWrittenOrder ?? 0,
    latestReadOrderByKey.peek(key) ?? 0,
    cache.get(key)?.readOrder ?? 0
  )
}

function beginActiveRead(key: string): () => void {
  const existing = activeReadsByKey.get(key)
  const record = existing ?? { count: 0, maxWrittenOrder: latestReadOrderByKey.peek(key) ?? 0 }
  record.count += 1
  if (!existing) {
    activeReadsByKey.set(key, record)
  }
  return () => {
    record.count -= 1
    if (record.count <= 0 && activeReadsByKey.get(key) === record) {
      activeReadsByKey.delete(key)
    }
  }
}

function clearIdleEvictTimer(): void {
  if (idleEvictTimer !== null) {
    clearTimeout(idleEvictTimer)
    idleEvictTimer = null
  }
}

function scheduleIdleEviction(): void {
  clearIdleEvictTimer()
  const oldest = cache.values().next().value
  if (!oldest) {
    return
  }
  const delayMs = Math.max(
    1,
    Math.min(IDLE_TTL_MS, oldest.lastHitAt + IDLE_TTL_MS - monotonicNow())
  )
  idleEvictTimer = setTimeout(evictExpiredTranscripts, delayMs)
  idleEvictTimer.unref?.()
}

function evictExpiredTranscripts(): void {
  idleEvictTimer = null
  const cutoff = monotonicNow() - IDLE_TTL_MS
  for (const [key, entry] of cache) {
    if (entry.lastHitAt <= cutoff) {
      cache.delete(key)
    } else {
      // Cache is ordered by lastHitAt ascending (MRU at tail).
      break
    }
  }
  scheduleIdleEviction()
}

function setCached(key: string, value: CachedTranscript): void {
  const now = monotonicNow()
  const cutoff = now - IDLE_TTL_MS
  for (const [candidateKey, candidate] of cache) {
    if (candidateKey === key) {
      continue
    }
    if (candidate.lastHitAt <= cutoff) {
      cache.delete(candidateKey)
    } else {
      break
    }
  }
  const unchanged = cache.get(key) === value
  value.lastHitAt = now
  cache.delete(key)
  cache.set(key, value)
  if (!unchanged) {
    let totalBytes = 0
    for (const entry of cache.values()) {
      totalBytes += entry.weightBytes
    }
    // Keep the newest while active even over budget to avoid reparsing a single large transcript on every read.
    while (cache.size > 1 && (cache.size > MAX_CACHE_ENTRIES || totalBytes > maxCacheBytes)) {
      const oldest = cache.keys().next().value
      if (oldest === undefined) {
        break
      }
      totalBytes -= cache.get(oldest)?.weightBytes ?? 0
      cache.delete(oldest)
    }
  }
  if (idleEvictTimer === null) {
    scheduleIdleEviction()
  }
}

function cacheKey(agent: AgentType, filePath: string): string {
  return `${agent}:${filePath}`
}

async function fileStat(filePath: string): Promise<{ mtimeMs: number; bytes: number }> {
  try {
    const stats = await wslGatedStat(filePath, 'exact')
    return { mtimeMs: stats.mtimeMs, bytes: stats.size }
  } catch (err) {
    // Preserve gate refusal; falling through would spend another deadline on a full read.
    if (err instanceof WslTranscriptFsError) {
      throw err
    }
    return { mtimeMs: Number.NaN, bytes: 0 }
  }
}

/** Cache by mtime/size; callers apply their own windows to the canonical full parse. */
export async function readNativeChatTranscriptCached(
  agent: AgentType,
  sessionId: string,
  transcriptPath?: string
): Promise<ReadTranscriptResult> {
  if (agent === 'hermes') {
    return canReadHermesTranscriptHere({ transcriptPath })
      ? readOpenCodeNativeChatTranscriptFull(sessionId, hermesTranscriptDeps)
      : { error: 'Transcript unavailable', notFound: true }
  }
  if (resolveNativeChatTranscriptAgent(agent) === 'opencode') {
    return readOpenCodeNativeChatTranscriptFull(
      sessionId,
      {},
      undefined,
      agent === 'zcode' ? 'zcode' : undefined
    )
  }
  const epoch = cacheEpoch
  let filePath: string | null
  try {
    filePath = await resolveSessionFilePath(agent, sessionId, {
      transcriptPath,
      includeCompressedCodex: true
    })
  } catch (err) {
    // Unavailability is neither cached nor marked missing; the next call must resolve again.
    return { error: wslTranscriptFsRefusal(err).message }
  }
  if (!filePath) {
    // First flush may not have happened; never cache a missing transcript.
    return { error: `No transcript found for ${agent} session ${sessionId}`, notFound: true }
  }

  const key = cacheKey(agent, filePath)
  const endActiveRead = beginActiveRead(key)
  try {
    let cached = epoch === cacheEpoch ? cache.get(key) : undefined
    let mtimeMs: number
    let bytes: number
    try {
      ;({ mtimeMs, bytes } = await fileStat(filePath))
    } catch (err) {
      // Failed stat cannot prove the cached parse stale; keep complete content visible through a distro stall,
      // unless a newer parse already superseded the captured entry before it was evicted.
      const current = epoch === cacheEpoch ? cache.get(key) : undefined
      const fallback =
        current ??
        (epoch === cacheEpoch && cached && cached.readOrder >= minReadOrderFor(key)
          ? cached
          : undefined)
      if (fallback) {
        setCached(key, fallback)
        return fallback.result
      }
      return { error: wslTranscriptFsRefusal(err).message }
    }
    cached = epoch === cacheEpoch ? cache.get(key) : undefined
    if (
      cached &&
      Number.isFinite(mtimeMs) &&
      cached.mtimeMs === mtimeMs &&
      cached.bytes === bytes
    ) {
      setCached(key, cached)
      return cached.result
    }

    if (!Number.isFinite(mtimeMs) || epoch !== cacheEpoch) {
      return await readNativeChatTranscript(agent, sessionId, { filePath })
    }

    return await inFlightReads.run(stableInFlightKey([key, mtimeMs, bytes, epoch]), async () => {
      const readOrder = ++nextReadOrder
      let decodedBytes = 0
      const result = await readNativeChatTranscript(agent, sessionId, {
        filePath,
        onDecodedBytes: (n) => {
          decodedBytes = n
        }
      })
      // Late parses must not overwrite a newer completed read (even if evicted) or repopulate a cleared cache.
      if (
        epoch === cacheEpoch &&
        minReadOrderFor(key) < readOrder &&
        !isRetryableReadError(result)
      ) {
        latestReadOrderByKey.set(key, readOrder)
        const active = activeReadsByKey.get(key)
        if (active && readOrder > active.maxWrittenOrder) {
          active.maxWrittenOrder = readOrder
        }
        const fallbackDecoded =
          !decodedBytes && isZstdTranscriptPath(filePath) && 'messages' in result
            ? Buffer.byteLength(JSON.stringify(result.messages))
            : 0
        const weightBytes = Math.max(bytes, decodedBytes || fallbackDecoded)
        setCached(key, {
          result,
          mtimeMs,
          bytes,
          weightBytes,
          readOrder,
          lastHitAt: monotonicNow()
        })
      }
      return result
    })
  } finally {
    endActiveRead()
  }
}

function isRetryableReadError(result: ReadTranscriptResult): boolean {
  return (
    'error' in result && (result.notFound === true || isWslTranscriptFsRefusalMessage(result.error))
  )
}

export function clearNativeChatTranscriptCache(): void {
  cacheEpoch += 1
  latestReadOrderByKey.clear()
  activeReadsByKey.clear()
  clearIdleEvictTimer()
  inFlightReads.clear()
  cache.clear()
}
