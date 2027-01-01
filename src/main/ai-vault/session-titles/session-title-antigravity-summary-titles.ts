import type { Stats } from 'node:fs'
import type { AiVaultSessionTitleRequest } from '#shared/ai-vault/contracts/ai-vault-session-title'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { wslGatedStat } from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { isDeterministicTranscriptReadMiss } from '../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
import { antigravitySummariesDbPathFromTranscriptPath } from '../scanners/antigravity/session-scanner-antigravity-paths'
import { readLocalAntigravitySummaryTitles } from '../scanners/antigravity/session-scanner-antigravity-summaries-db'

const SUMMARY_TITLE_CACHE_MAX_DBS = 32
const SUMMARY_TITLE_CACHE_MAX_IDS_PER_DB = 1_024

type CachedSummaryDbTitles = { signature: string; titles: Map<string, string | null> }
const summaryTitleCache = new Map<string, CachedSummaryDbTitles>()
const failedSummaryMaps = new WeakSet<Map<string, string | null>>()

/** `(databasePath, conversationId) => picker title`, or `null` when the store cannot name it. */
export type AntigravitySummaryTitleLookup = (
  dbPath: string,
  sessionId: string
) => Promise<string | null>

export async function statAntigravitySummaryDb(
  dbPath: string,
  signal?: AbortSignal,
  statFile: (p: string, s?: AbortSignal) => Promise<Stats> = (p, s) => wslGatedStat(p, 'scan', s)
): Promise<{ signature: string; mtimeMs: number } | null> {
  const part = async (p: string, optional: boolean) => {
    const miss = optional ? { sig: 'missing', mtimeMs: -1 } : null
    try {
      const s = await statFile(p, signal)
      // Read-only WAL opens can create/remove a 0-byte -wal file; treat empty WAL as absent.
      return !s.isFile() || (optional && s.size === 0)
        ? miss
        : {
            sig: `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}:${s.mode}`,
            mtimeMs: s.mtimeMs
          }
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return miss
      }
      throw error
    }
  }
  const db = signal?.aborted ? null : await part(dbPath, false)
  const wal = db && !signal?.aborted ? await part(`${dbPath}-wal`, true) : null
  return db && wal && !signal?.aborted
    ? { signature: `${db.sig}|${wal.sig}`, mtimeMs: Math.max(db.mtimeMs, wal.mtimeMs) }
    : null
}

export function lruSet<K, V>(map: Map<K, V>, key: K, value: V, max: number): void {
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
  const fail = (base?: Map<string, string | null>) => {
    const map = new Map(base)
    if (!signal?.aborted) {
      failedSummaryMaps.add(map)
    }
    return map
  }
  let statError: unknown = null
  const signature = await statAntigravitySummaryDb(dbPath, signal).then(
    (s) => s?.signature ?? null,
    (error: unknown) => ((statError = error), null)
  )
  if (!signature) {
    if (!signal?.aborted) {
      summaryTitleCache.delete(dbPath)
    }
    return statError && !isDeterministicTranscriptReadMiss(statError) ? fail() : new Map()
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
    return fail(sameSig ? existing.titles : undefined)
  }
  const base = sameSig ? existing.titles : undefined
  const after = (await statAntigravitySummaryDb(dbPath, signal).catch(() => null))?.signature
  if (after !== signature) {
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
  signal?: AbortSignal,
  onFailedRead?: (sessionId: string) => void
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
    const map = await titles
    if (failedSummaryMaps.has(map) && !map.has(sessionId)) {
      onFailedRead?.(sessionId)
    }
    return map.get(sessionId) ?? null
  }
}
