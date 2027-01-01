import type { AiVaultSessionTitleRequest } from '#shared/ai-vault/contracts/ai-vault-session-title'
import { wslGatedStat } from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { antigravitySummariesDbPathFromTranscriptPath } from '../scanners/antigravity/session-scanner-antigravity-paths'
import { readLocalAntigravitySummaryTitles } from '../scanners/antigravity/session-scanner-antigravity-summaries-db'

const SUMMARY_TITLE_CACHE_MAX_DBS = 32
const SUMMARY_TITLE_CACHE_MAX_IDS_PER_DB = 1_024

type CachedSummaryDbTitles = { signature: string; titles: Map<string, string | null> }
const summaryTitleCache = new Map<string, CachedSummaryDbTitles>()

/** `(databasePath, conversationId) => picker title`, or `null` when the store cannot name it. */
export type AntigravitySummaryTitleLookup = (
  dbPath: string,
  sessionId: string
) => Promise<string | null>

export async function statAntigravitySummaryDb(
  dbPath: string,
  signal?: AbortSignal
): Promise<{ signature: string; mtimeMs: number } | null> {
  if (signal?.aborted) {
    return null
  }
  const part = async (
    filePath: string,
    optional: boolean
  ): Promise<{ sig: string; mtimeMs: number } | null> => {
    try {
      const s = await wslGatedStat(filePath, 'scan', signal)
      // Read-only WAL opens can create/remove a 0-byte -wal file; treat empty WAL as absent.
      if (!s.isFile() || (optional && s.size === 0)) {
        return optional ? { sig: 'missing', mtimeMs: -1 } : null
      }
      return {
        sig: `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}:${s.mode}`,
        mtimeMs: s.mtimeMs
      }
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error ? error.code : null
      return optional && (code === 'ENOENT' || code === 'ENOTDIR')
        ? { sig: 'missing', mtimeMs: -1 }
        : null
    }
  }
  const [dbPart, walPart] = await Promise.all([part(dbPath, false), part(`${dbPath}-wal`, true)])
  return dbPart && dbPart.sig !== 'missing' && walPart && !signal?.aborted
    ? {
        signature: `${dbPart.sig}|${walPart.sig}`,
        mtimeMs: Math.max(dbPart.mtimeMs, walPart.mtimeMs)
      }
    : null
}

async function statSummaryDbSignature(
  dbPath: string,
  signal?: AbortSignal
): Promise<string | null> {
  return (await statAntigravitySummaryDb(dbPath, signal))?.signature ?? null
}

function lruSet<K, V>(map: Map<K, V>, key: K, value: V, max: number): void {
  map.delete(key)
  map.set(key, value)
  const oldest = map.size > max ? map.keys().next() : undefined
  if (oldest && !oldest.done) {
    map.delete(oldest.value)
  }
}

function mergeTitles(
  target: Map<string, string | null>,
  ids: readonly string[],
  read: ReadonlyMap<string, string>
): Map<string, string | null> {
  for (const id of ids) {
    lruSet(target, id, read.get(id) ?? null, SUMMARY_TITLE_CACHE_MAX_IDS_PER_DB)
  }
  return target
}

async function readCachedSummaryTitles(
  dbPath: string,
  ids: readonly string[],
  signal?: AbortSignal
): Promise<Map<string, string | null>> {
  const signature = await statSummaryDbSignature(dbPath, signal)
  if (!signature) {
    if (!signal?.aborted) {
      summaryTitleCache.delete(dbPath)
    }
    return new Map()
  }
  const existing = summaryTitleCache.get(dbPath)
  const sameSig = existing?.signature === signature
  const queryIds = sameSig ? ids.filter((id) => !existing.titles.has(id)) : ids
  if (sameSig) {
    lruSet(summaryTitleCache, dbPath, existing, SUMMARY_TITLE_CACHE_MAX_DBS)
    if (queryIds.length === 0) {
      return existing.titles
    }
  }
  const read = await readLocalAntigravitySummaryTitles(dbPath, queryIds, signal).catch(() => null)
  if (!read || signal?.aborted) {
    if (!sameSig && existing && summaryTitleCache.get(dbPath) === existing) {
      summaryTitleCache.delete(dbPath)
    }
    return sameSig ? existing.titles : new Map()
  }
  const base = sameSig ? existing.titles : undefined
  if ((await statSummaryDbSignature(dbPath, signal)) !== signature) {
    return mergeTitles(new Map(base), queryIds, read)
  }
  const current = summaryTitleCache.get(dbPath)
  if (current?.signature === signature) {
    return mergeTitles(current.titles, queryIds, read)
  }
  const titles = mergeTitles(new Map(base), queryIds, read)
  lruSet(summaryTitleCache, dbPath, { signature, titles }, SUMMARY_TITLE_CACHE_MAX_DBS)
  return titles
}

/** A `/resume` rename lands in `conversation_summaries.title`, batched once per database and stat-cached across polls. */
export function createAntigravitySummaryTitleLookup(
  requests: readonly AiVaultSessionTitleRequest[],
  signal?: AbortSignal
): AntigravitySummaryTitleLookup {
  const idsByDbPath = new Map<string, Set<string>>()
  for (const request of requests) {
    const transcriptPath = request.transcriptPath?.trim()
    const dbPath =
      request.agent === 'antigravity' && transcriptPath
        ? antigravitySummariesDbPathFromTranscriptPath(transcriptPath)
        : null
    if (dbPath) {
      const ids = idsByDbPath.get(dbPath) ?? new Set<string>()
      ids.add(request.sessionId)
      idsByDbPath.set(dbPath, ids)
    }
  }
  const pending = new Map<string, Promise<Map<string, string | null>>>()
  return async (dbPath, sessionId) => {
    const ids = idsByDbPath.get(dbPath)
    if (!ids) {
      return null
    }
    let titles = pending.get(dbPath)
    if (!titles) {
      titles = readCachedSummaryTitles(dbPath, [...ids], signal)
      pending.set(dbPath, titles)
    }
    return (await titles).get(sessionId) ?? null
  }
}
