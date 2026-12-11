import { resolveNativeChatTranscriptAgent } from '../../shared/native-chat/native-chat-agent-support'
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
}

const cache = new Map<string, CachedTranscript>()
const inFlightReads = new InFlightPromiseDedupe<ReadTranscriptResult>()
let cacheEpoch = 0
let nextReadOrder = 0

const MAX_CACHE_ENTRIES = 50
// Count alone permits gigabytes of full transcripts; cap raw bytes (~2-3x V8 heap) and evict on idle.
const MAX_CACHE_BYTES = 48 * 1024 * 1024
const IDLE_EVICT_MS = 3 * 60_000
let maxCacheBytes = MAX_CACHE_BYTES
let idleEvictTimer: ReturnType<typeof setTimeout> | null = null

function cancelIdleEviction(): void {
  if (idleEvictTimer !== null) {
    clearTimeout(idleEvictTimer)
    idleEvictTimer = null
  }
}

function armIdleEviction(): void {
  cancelIdleEviction()
  const timer = setTimeout(() => {
    idleEvictTimer = null
    cache.clear()
  }, IDLE_EVICT_MS)
  timer.unref?.()
  idleEvictTimer = timer
}

function setCached(key: string, value: CachedTranscript): void {
  cache.delete(key)
  cache.set(key, value)
  let totalBytes = 0
  for (const entry of cache.values()) {
    totalBytes += entry.weightBytes
  }
  // Keep the newest even over budget to avoid reparsing a single large active transcript on every read.
  while (cache.size > 1 && (cache.size > MAX_CACHE_ENTRIES || totalBytes > maxCacheBytes)) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) {
      break
    }
    totalBytes -= cache.get(oldest)?.weightBytes ?? 0
    cache.delete(oldest)
  }
  if (cache.size > 0) {
    armIdleEviction()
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
  let cached = epoch === cacheEpoch ? cache.get(key) : undefined
  let mtimeMs: number
  let bytes: number
  try {
    ;({ mtimeMs, bytes } = await fileStat(filePath))
  } catch (err) {
    // Failed stat cannot prove the cached parse stale; keep complete content visible through a distro stall.
    cached = epoch === cacheEpoch ? (cache.get(key) ?? cached) : undefined
    if (cached) {
      setCached(key, cached)
      return cached.result
    }
    return { error: wslTranscriptFsRefusal(err).message }
  }
  cached = epoch === cacheEpoch ? cache.get(key) : undefined
  if (cached && Number.isFinite(mtimeMs) && cached.mtimeMs === mtimeMs && cached.bytes === bytes) {
    setCached(key, cached)
    return cached.result
  }

  if (!Number.isFinite(mtimeMs) || epoch !== cacheEpoch) {
    return readNativeChatTranscript(agent, sessionId, { filePath })
  }

  return inFlightReads.run(stableInFlightKey([key, mtimeMs, bytes, epoch]), async () => {
    const readOrder = ++nextReadOrder
    let decodedBytes = 0
    const result = await readNativeChatTranscript(agent, sessionId, {
      filePath,
      onDecodedBytes: (n) => {
        decodedBytes = n
      }
    })
    // Late parses must not overwrite a newer completed read or repopulate a cleared cache.
    if (
      epoch === cacheEpoch &&
      (cache.get(key)?.readOrder ?? 0) < readOrder &&
      !isRetryableReadError(result)
    ) {
      const fallbackDecoded =
        !decodedBytes && isZstdTranscriptPath(filePath) && 'messages' in result
          ? Buffer.byteLength(JSON.stringify(result.messages))
          : 0
      const weightBytes = Math.max(bytes, decodedBytes || fallbackDecoded)
      setCached(key, { result, mtimeMs, bytes, weightBytes, readOrder })
    }
    return result
  })
}

function isRetryableReadError(result: ReadTranscriptResult): boolean {
  return (
    'error' in result && (result.notFound === true || isWslTranscriptFsRefusalMessage(result.error))
  )
}

export function clearNativeChatTranscriptCache(): void {
  cacheEpoch += 1
  cancelIdleEviction()
  inFlightReads.clear()
  cache.clear()
}
