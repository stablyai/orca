// Scanner-owned SQLite rows back the hot cache; failures fall back to transcript parsing (#9210).
import { stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import { splitOpenCodeSqliteCandidate } from '../../../shared/agent-session/lifecycle/provider-handles/opencode-sqlite-session-path'
import type SyncDatabase from '../../sqlite/sync-database'
import { SessionParseCacheDatabase } from './session-parse-cache-database'
import { deleteOrphanResumePoints, deleteResumePointRow } from './session-resume-points-table'
import { importLegacySessionParseCacheJson } from './session-parse-cache-legacy-json'
import { withSessionParseCacheTrace } from './session-parse-cache-trace'
import {
  pruneOtherSessionParseCacheVersions,
  sessionParseCacheDatabasePath
} from './session-parse-cache-version-files'
import {
  invalidateSessionParseCacheEntry,
  scopeCwdStampOf,
  sessionParseCacheTranscriptPath,
  setSessionParseCacheColdTier,
  trimSessionParseCacheForIdle,
  type PersistedSessionParseCacheEntry,
  type SessionScopeCwdRead,
  type SessionScopeCwdStamp
} from './session-parse-cache-store'

const WRITE_DEBOUNCE_MS = 1_500
const WRITE_MAX_WAIT_MS = 15_000
const WRITE_CHUNK_ROWS = 500
// A long cold scan queues rows faster than the debounce fires; flush at this size so the queue stays bounded.
const WRITE_FLUSH_ROWS = 2_000
// Recheck inactive native rows for missing transcripts; inactivity alone does not evict them.
const RECHECK_AFTER_MS = 30 * 24 * 60 * 60_000
// Bound cleanup work per scanner start.
const RECHECK_BATCH_ROWS = 1_000
const RECHECK_CONCURRENCY = 8
// Never stat WSL rows: stopped distros can boot or hang; expire unused rows after 180 days instead.
const WSL_PATH_GLOB = '[\\/][\\/][wW][sS][lL][.$]*'
const WSL_EXPIRE_AFTER_MS = 180 * 24 * 60 * 60_000

export type SessionParseCachePersistenceOptions = {
  // The legacy JSON file; the database sits beside it.
  filePath: string
  appVersion: string
}

let options: SessionParseCachePersistenceOptions | null = null
let owner = false
// Undefined is unopened; null disables persistence for this process.
let database: SessionParseCacheDatabase | null | undefined
const pendingWrites = new Map<string, PersistedSessionParseCacheEntry>()
const pendingScopeCwds = new Map<string, SessionScopeCwdStamp>()
let writeTimer: NodeJS.Timeout | null = null
let lostWrites = 0
let pendingSince: number | null = null

/** Main passes cache options to the scanner child without opening the database. */
export function configureSessionParseCachePersistence(
  next: SessionParseCachePersistenceOptions
): void {
  options = { ...next }
}

/** Only the scanner child owns database read-through and write-back. */
export function initSessionParseCachePersistence(next: SessionParseCachePersistenceOptions): void {
  configureSessionParseCachePersistence(next)
  owner = true
  setSessionParseCacheColdTier({
    read: readRow,
    stored: queueWrite,
    deleted: deleteRow,
    readScopeCwds,
    storedScopeCwd: queueScopeCwdWrite
  })
}

export function getSessionParseCachePersistenceOptions(): SessionParseCachePersistenceOptions | null {
  return options ? { ...options } : null
}

export function resetSessionParseCachePersistenceForTests(): void {
  clearWriteTimer()
  pendingWrites.clear()
  pendingScopeCwds.clear()
  database?.close()
  database = undefined
  options = null
  owner = false
  setSessionParseCacheColdTier(null)
}

/** Flush queued chunks before exit or idle trim instead of waiting for debounce. */
export async function flushSessionParseCachePersist(options?: {
  canTrim?: () => boolean
}): Promise<void> {
  clearWriteTimer()
  if (pendingWrites.size > 0 || pendingScopeCwds.size > 0) {
    await withSessionParseCacheTrace('flush', async () => {
      while (pendingWrites.size > 0) {
        const chunk = takeWriteChunk(pendingWrites)
        const db = openedDatabase()
        if (db?.isOpen !== true || !db.write(chunk, Date.now())) {
          lostWrites++
          // A database that is gone (none, or closed after corruption) leaves memory the only copy, as before;
          // one that rejected the write must not have its rows claimed by memory, unless a newer one is queued.
          for (const [key] of db?.isOpen === true ? chunk : []) {
            if (!pendingWrites.has(key)) {
              invalidateSessionParseCacheEntry(sessionParseCacheTranscriptPath(key))
            }
          }
        }
        if (pendingWrites.size > 0) {
          await yieldToEventLoop()
        }
      }
      while (pendingScopeCwds.size > 0) {
        const chunk = takeWriteChunk(pendingScopeCwds)
        openedDatabase()?.writeScopeCwds(chunk, Date.now())
        if (pendingScopeCwds.size > 0) {
          await yieldToEventLoop()
        }
      }
    })
  }
  // Recheck idle and SQLite availability after yields so a new scan never loses scopeKnowledge or unbacked rows.
  if (
    options?.canTrim?.() &&
    database?.isOpen === true &&
    pendingWrites.size === 0 &&
    pendingScopeCwds.size === 0
  ) {
    trimSessionParseCacheForIdle()
    database.shrinkMemory()
  }
}

function takeWriteChunk<T>(pending: Map<string, T>): [string, T][] {
  const chunk: [string, T][] = []
  for (const row of pending) {
    chunk.push(row)
    pending.delete(row[0])
    if (chunk.length === WRITE_CHUNK_ROWS) {
      break
    }
  }
  return chunk
}

/** Increases whenever queued rows failed to reach the database, so readers of evicted rows can tell. */
export function sessionParseCacheLostWrites(): number {
  return lostWrites
}

/** Side-table access for scanner-child callers; a missing or failed database is a miss. */
export function withSessionParseCacheDatabase<T>(
  operation: (db: SyncDatabase) => T,
  fallback: T
): T {
  return openedDatabase()?.sql(operation, fallback) ?? fallback
}

function openedDatabase(): SessionParseCacheDatabase | null {
  if (database !== undefined || !owner || options === null) {
    return database ?? null
  }
  try {
    const directory = dirname(options.filePath)
    const path = sessionParseCacheDatabasePath(directory)
    database = new SessionParseCacheDatabase(path)
    importLegacySessionParseCacheJson(options.filePath, database, Date.now())
    pruneOtherSessionParseCacheVersions(directory, path)
    const opened = database
    void withSessionParseCacheTrace('prune', () => dropRowsForMissingTranscripts(opened))
  } catch (error) {
    console.debug('[ai-vault] session parse cache database unavailable', error)
    database = null
  }
  return database
}

// Native expiry needs filesystem absence; WSL rows instead use age to avoid probing distros.
async function dropRowsForMissingTranscripts(db: SessionParseCacheDatabase): Promise<void> {
  let dropped = db.sql(deleteOrphanResumePoints, false)
  dropped = db.deleteSeenBefore(Date.now() - WSL_EXPIRE_AFTER_MS, WSL_PATH_GLOB) || dropped
  const cutoff = Date.now() - RECHECK_AFTER_MS
  const stale = db.pathsSeenBefore(cutoff, RECHECK_BATCH_ROWS, WSL_PATH_GLOB)
  for (let start = 0; start < stale.length; start += RECHECK_CONCURRENCY) {
    const paths = stale.slice(start, start + RECHECK_CONCURRENCY)
    const missing = await Promise.all(
      paths.map((path) => transcriptMissing(sessionParseCacheTranscriptPath(path)))
    )
    const absent = paths.filter((_, index) => missing[index])
    db.applyTranscriptChecks(
      absent,
      paths.filter((_, index) => !missing[index]),
      cutoff
    )
    dropped ||= absent.length > 0
  }
  if (dropped) {
    db.reclaimSpace()
  }
}

// Synthetic db#session keys use the database file as the transcript for existence checks.
async function transcriptMissing(path: string): Promise<boolean> {
  const sqliteSession = splitOpenCodeSqliteCandidate(path, 'any')
  return (await pathMissing(path)) && (!sqliteSession || (await pathMissing(sqliteSession.dbPath)))
}

// Permission failures and slow mounts do not prove absence.
async function pathMissing(path: string): Promise<boolean> {
  try {
    await stat(path)
    return false
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined
    return code === 'ENOENT' || code === 'ENOTDIR'
  }
}

function readRow(path: string): PersistedSessionParseCacheEntry | undefined {
  return pendingWrites.get(path) ?? openedDatabase()?.read(path)
}

function readScopeCwds(paths: readonly string[]): SessionScopeCwdRead {
  const result: SessionScopeCwdRead = openedDatabase()?.readScopeCwds(paths) ?? {
    found: new Map(),
    parsed: false,
    read: false
  }
  const found = result.found
  for (const path of paths) {
    const row = pendingWrites.get(path)
    const read = pendingScopeCwds.get(path)
    if (row !== undefined || read !== undefined) {
      found.set(path, {
        ...found.get(path),
        ...(row === undefined ? {} : { parsed: scopeCwdStampOf(row) }),
        ...(read === undefined ? {} : { read })
      })
    }
  }
  return result
}

function queueScopeCwdWrite(path: string, stamp: SessionScopeCwdStamp): void {
  pendingScopeCwds.delete(path)
  pendingScopeCwds.set(path, stamp)
  scheduleFlush()
}

function queueWrite(path: string, entry: PersistedSessionParseCacheEntry): void {
  pendingWrites.delete(path)
  pendingWrites.set(path, entry)
  scheduleFlush()
}

function scheduleFlush(): void {
  const now = Date.now()
  pendingSince ??= now
  if (writeTimer) {
    clearTimeout(writeTimer)
  }
  const full = pendingWrites.size >= WRITE_FLUSH_ROWS || pendingScopeCwds.size >= WRITE_FLUSH_ROWS
  writeTimer = setTimeout(
    () => void flushSessionParseCachePersist(),
    full ? 0 : Math.max(0, Math.min(WRITE_DEBOUNCE_MS, pendingSince + WRITE_MAX_WAIT_MS - now))
  )
  writeTimer.unref?.()
}

// Delete immediately so queued writes and later cold lookups cannot resurrect the row.
function deleteRow(path: string): void {
  pendingWrites.delete(path)
  pendingScopeCwds.delete(path)
  openedDatabase()?.delete(path)
  // Invalidation and forced whole reads must not resume from the saved fold either.
  withSessionParseCacheDatabase((db) => deleteResumePointRow(db, path), undefined)
}

function clearWriteTimer(): void {
  if (writeTimer) {
    clearTimeout(writeTimer)
    writeTimer = null
  }
  pendingSince = null
}
