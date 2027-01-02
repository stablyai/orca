import { createHash } from 'node:crypto'
import type { AiVaultScanIssue } from '#shared/ai-vault/contracts/ai-vault-types'
import {
  splitOpenCodeSqliteCandidate,
  type SqliteSessionAgent
} from '#shared/agent-session/lifecycle/provider-handles/opencode-sqlite-session-path'
import type { SessionFileCandidate } from '../../../session-scanner-types'
import { readSqliteFileStamp } from '../../session-scanner-sqlite-file-stamp'

const MAX_LIST_CACHE_ENTRIES = 64
const MAX_LIST_CACHED_CANDIDATES = 100_000
const MAX_STORED_IDS_CACHE_ENTRIES = 32
const MAX_STORED_IDS_CACHED_VALUES = 50_000

type CachedListEntry = {
  dbPath: string
  fileStampToken: string
  candidates: SessionFileCandidate[]
}

type CachedStoredIdsEntry = {
  dbPath: string
  fileStampToken: string
  ids: string[]
}

const listCache = new Map<string, CachedListEntry>()
const storedIdsCache = new Map<string, CachedStoredIdsEntry>()

function canUseFileStampCache(dbPath: string): boolean {
  return process.platform !== 'win32' && !/^[\\/]{2}/.test(dbPath)
}

function appendClonedCandidates(
  target: SessionFileCandidate[],
  candidates: readonly SessionFileCandidate[]
): void {
  for (const candidate of candidates) {
    target.push({ ...candidate, file: { ...candidate.file } })
  }
}

function listCacheKey(
  agent: SqliteSessionAgent,
  dbPath: string,
  limit: number,
  scopePaths: readonly string[] | undefined
): string {
  const normalizedScope = scopePaths?.length ? [...new Set(scopePaths)].sort() : []
  return JSON.stringify([agent, dbPath, Number.isFinite(limit) ? limit : null, normalizedScope])
}

function storedIdsCacheKey(dbPath: string, sessionIds: readonly string[]): string {
  const digest = createHash('sha256').update(JSON.stringify(sessionIds)).digest('hex')
  return JSON.stringify([dbPath, digest])
}

function evictStaleForDbPath(dbPath: string, currentToken: string | null): void {
  for (const [key, entry] of listCache) {
    if (
      entry.dbPath === dbPath &&
      (currentToken === null || entry.fileStampToken !== currentToken)
    ) {
      listCache.delete(key)
    }
  }
  for (const [key, entry] of storedIdsCache) {
    if (
      entry.dbPath === dbPath &&
      (currentToken === null || entry.fileStampToken !== currentToken)
    ) {
      storedIdsCache.delete(key)
    }
  }
}

function saveListCache(
  key: string,
  dbPath: string,
  fileStampToken: string,
  candidates: SessionFileCandidate[]
): void {
  listCache.delete(key)
  if (candidates.length > MAX_LIST_CACHED_CANDIDATES) {
    return
  }
  listCache.set(key, { dbPath, fileStampToken, candidates })
  let totalCandidates = 0
  for (const entry of listCache.values()) {
    totalCandidates += entry.candidates.length
  }
  while (listCache.size > MAX_LIST_CACHE_ENTRIES || totalCandidates > MAX_LIST_CACHED_CANDIDATES) {
    const oldest = listCache.entries().next().value
    if (!oldest) {
      break
    }
    listCache.delete(oldest[0])
    totalCandidates -= oldest[1].candidates.length
  }
}

function saveStoredIdsCache(
  key: string,
  dbPath: string,
  fileStampToken: string,
  ids: string[]
): void {
  storedIdsCache.delete(key)
  if (ids.length > MAX_STORED_IDS_CACHED_VALUES) {
    return
  }
  storedIdsCache.set(key, { dbPath, fileStampToken, ids })
  let totalIds = 0
  for (const entry of storedIdsCache.values()) {
    totalIds += entry.ids.length
  }
  while (
    storedIdsCache.size > MAX_STORED_IDS_CACHE_ENTRIES ||
    totalIds > MAX_STORED_IDS_CACHED_VALUES
  ) {
    const oldest = storedIdsCache.entries().next().value
    if (!oldest) {
      break
    }
    storedIdsCache.delete(oldest[0])
    totalIds -= oldest[1].ids.length
  }
}

function mergeMultiDbCandidates(
  agent: SqliteSessionAgent,
  candidates: SessionFileCandidate[]
): SessionFileCandidate[] {
  if (agent === 'devin') {
    return candidates
  }
  if (agent === 'hermes') {
    return candidates.sort((left, right) => right.file.mtimeMs - left.file.mtimeMs)
  }
  const bySessionId = new Map<string, SessionFileCandidate>()
  for (const candidate of candidates) {
    const parsed = splitOpenCodeSqliteCandidate(candidate.file.path, agent)
    if (!parsed) {
      continue
    }
    const previous = bySessionId.get(parsed.sessionId)
    if (!previous || candidate.file.mtimeMs > previous.file.mtimeMs) {
      bySessionId.set(parsed.sessionId, candidate)
    }
  }
  return [...bySessionId.values()].sort((left, right) => right.file.mtimeMs - left.file.mtimeMs)
}

/** Reuse quiet per-DB list results while their settled POSIX DB+WAL file stamp is unchanged. */
export async function listOpenCodeSqliteSessionsCached(args: {
  agent: SqliteSessionAgent
  dbPaths: readonly string[]
  limit: number
  scopePaths?: readonly string[]
  readDb: (dbPath: string, issues: AiVaultScanIssue[]) => Promise<SessionFileCandidate[]>
}): Promise<{ candidates: SessionFileCandidate[]; issues: AiVaultScanIssue[] }> {
  const issues: AiVaultScanIssue[] = []
  if (args.dbPaths.length === 0) {
    return { candidates: [], issues }
  }
  const combined: SessionFileCandidate[] = []
  for (const dbPath of args.dbPaths) {
    if (!canUseFileStampCache(dbPath)) {
      const dbIssues: AiVaultScanIssue[] = []
      const rows = await args.readDb(dbPath, dbIssues)
      issues.push(...dbIssues)
      appendClonedCandidates(combined, rows)
      continue
    }
    const key = listCacheKey(args.agent, dbPath, args.limit, args.scopePaths)
    const stampBefore = readSqliteFileStamp(dbPath)
    const tokenBefore = stampBefore?.token ?? null
    const cached = tokenBefore !== null ? listCache.get(key) : undefined
    if (cached && cached.fileStampToken === tokenBefore) {
      listCache.delete(key)
      listCache.set(key, cached)
      appendClonedCandidates(combined, cached.candidates)
      continue
    }
    evictStaleForDbPath(dbPath, tokenBefore)
    const dbIssues: AiVaultScanIssue[] = []
    let rows: SessionFileCandidate[]
    try {
      rows = await args.readDb(dbPath, dbIssues)
    } catch (error) {
      evictStaleForDbPath(dbPath, null)
      throw error
    }
    if (dbIssues.length > 0) {
      issues.push(...dbIssues)
      evictStaleForDbPath(dbPath, null)
    } else if (tokenBefore !== null && readSqliteFileStamp(dbPath)?.token === tokenBefore) {
      saveListCache(key, dbPath, tokenBefore, rows)
    }
    appendClonedCandidates(combined, rows)
  }
  const candidates =
    args.dbPaths.length > 1 ? mergeMultiDbCandidates(args.agent, combined) : combined
  return { candidates, issues }
}

/** Reuse quiet stored-session-ID probes while the settled POSIX DB+WAL file stamp is unchanged. */
export function readStoredOpenCodeSessionIdsCached(args: {
  dbPath: string
  sessionIds: readonly string[]
  readIds: (dbPath: string, sessionIds: readonly string[]) => string[]
}): string[] {
  if (!canUseFileStampCache(args.dbPath)) {
    return args.readIds(args.dbPath, args.sessionIds).slice()
  }
  const key = storedIdsCacheKey(args.dbPath, args.sessionIds)
  const stampBefore = readSqliteFileStamp(args.dbPath)
  const tokenBefore = stampBefore?.token ?? null
  const cached = tokenBefore !== null ? storedIdsCache.get(key) : undefined
  if (cached && cached.fileStampToken === tokenBefore) {
    storedIdsCache.delete(key)
    storedIdsCache.set(key, cached)
    return cached.ids.slice()
  }
  evictStaleForDbPath(args.dbPath, tokenBefore)
  try {
    const ids = args.readIds(args.dbPath, args.sessionIds)
    if (tokenBefore !== null && readSqliteFileStamp(args.dbPath)?.token === tokenBefore) {
      saveStoredIdsCache(key, args.dbPath, tokenBefore, ids)
    }
    return ids.slice()
  } catch (error) {
    evictStaleForDbPath(args.dbPath, null)
    throw error
  }
}

export function clearOpenCodeSqliteDiscoveryCache(): void {
  listCache.clear()
  storedIdsCache.clear()
}
