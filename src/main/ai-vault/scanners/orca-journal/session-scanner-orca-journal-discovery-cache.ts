import { existsSync, statSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { extractString } from '#shared/text/trimmed-string'
import { tableExists } from '../../../sqlite/sqlite-schema-probes'
import type Database from '../../../sqlite/sync-database'
import { asRecord } from '../../parsing/session-record-fields'
import {
  openCodeDatabaseScanIssue,
  readOpenCodeDatabase
} from '../opencode/sqlite/session-scanner-opencode-sqlite-open'
import type {
  OrcaJournalDiscoverRequest,
  OrcaJournalDiscoveryRow,
  OrcaJournalDiscoverValue
} from './orca-journal-sqlite-protocol'

export const FORGOTTEN_CHAT_PREFIX = 'journal.forgotten-chat:'
const FORGOTTEN_CHAT_UPPER_BOUND = 'journal.forgotten-chat;'
const STATE_PAGE_SIZE = 1024
const STAMP_SETTLE_MS = 3_000
const MAX_CACHED_DBS = 4
const MAX_CACHED_SESSIONS = 200_000

export type CachedJournalStateEntry = {
  epoch: string
  lastSequence: number
  lastActivityAt: number
  row: OrcaJournalDiscoveryRow | null
}

type SqliteFileStamp = { dbIdentity: string; token: string | null }
type FileStat = { id: string; sig: string; settled: boolean } | 'missing' | null
type RecordMap = Readonly<Record<string, string>> | undefined
type CachedJournalDiscovery = {
  dbIdentity: string
  fileStampToken: string | null
  folderWorkspacePathsById: RecordMap
  taskFolderRootsByWorkspaceId: RecordMap
  entries: Map<string, CachedJournalStateEntry>
  rows: OrcaJournalDiscoveryRow[]
}
type DirtyRowReader = (
  db: Database,
  sessionIds: readonly string[],
  entries: Map<string, CachedJournalStateEntry>
) => boolean
type DiscoverCachedArgs = {
  request: OrcaJournalDiscoverRequest
  onSnapshot: (ms: number) => void
  isCancelled?: () => boolean
  readDirtyRows: DirtyRowReader
}
type JournalScanResult =
  | { status: 'schema-missing' | 'cancelled' }
  | { status: 'ok'; entries: Map<string, CachedJournalStateEntry>; rows: OrcaJournalDiscoveryRow[] }

const discoveryCache = new Map<string, CachedJournalDiscovery>()

export function normalizeJournalTimestamp(value: unknown): number {
  const numeric = Number(value ?? 0)
  return Number.isFinite(numeric) ? numeric : 0
}

export function hasJournalDiscoveryTables(db: Database): boolean {
  return (
    tableExists(db, 'agent_session_records') &&
    tableExists(db, 'journal_chat_state') &&
    tableExists(db, 'journal_items')
  )
}

function readForgottenSessionIds(db: Database, onSnapshot: (ms: number) => void): Set<string> {
  const forgotten = new Set<string>()
  if (!tableExists(db, 'agent_session_store_meta')) {
    return forgotten
  }
  const startedAt = performance.now()
  let rows: unknown[]
  try {
    rows = db
      .prepare('SELECT key FROM agent_session_store_meta WHERE key >= ? AND key < ?')
      .all(FORGOTTEN_CHAT_PREFIX, FORGOTTEN_CHAT_UPPER_BOUND)
  } finally {
    onSnapshot(performance.now() - startedAt)
  }
  for (const raw of rows) {
    const key = extractString(asRecord(raw)?.key)
    if (key?.startsWith(FORGOTTEN_CHAT_PREFIX)) {
      forgotten.add(key.slice(FORGOTTEN_CHAT_PREFIX.length))
    }
  }
  return forgotten
}

function sameOptionalRecord(a: RecordMap, b: RecordMap): boolean {
  if (a === b) {
    return true
  }
  const keys = a ? Object.keys(a) : []
  return (
    keys.length === (b ? Object.keys(b).length : 0) &&
    keys.every((k) => a !== undefined && b !== undefined && Object.hasOwn(b, k) && a[k] === b[k])
  )
}

function cloneRecord(map: RecordMap): RecordMap {
  return map ? { ...map } : undefined
}

function statFile(path: string, cutoff: bigint): FileStat {
  try {
    const info = statSync(path, { bigint: true, throwIfNoEntry: false })
    if (!info) {
      return 'missing'
    }
    if (!info.isFile() || info.dev === 0n || info.ino === 0n) {
      return null
    }
    return {
      id: `${info.dev}:${info.ino}`,
      sig: `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`,
      settled: info.mtimeMs < cutoff && info.ctimeMs < cutoff
    }
  } catch {
    return null
  }
}

function readSqliteFileStamp(dbPath: string): SqliteFileStamp | null {
  const cutoff = BigInt(Date.now() - STAMP_SETTLE_MS)
  const db = statFile(dbPath, cutoff)
  if (!db || db === 'missing') {
    return null
  }
  // Windows can defer write timestamps on open SQLite handles; UNC shares can skew mtimes.
  if (process.platform === 'win32' || /^[\\/]{2}/.test(dbPath)) {
    return { dbIdentity: db.id, token: null }
  }
  const wal = statFile(`${dbPath}-wal`, cutoff)
  const journal = statFile(`${dbPath}-journal`, cutoff)
  // Re-stat the main DB after checking WAL so a checkpoint between stats cannot look unchanged.
  const dbAfter = wal && journal === 'missing' ? statFile(dbPath, cutoff) : null
  if (!wal || !dbAfter || dbAfter === 'missing' || dbAfter.sig !== db.sig) {
    return { dbIdentity: db.id, token: null }
  }
  const settled = db.settled && (wal === 'missing' || wal.settled)
  return {
    dbIdentity: db.id,
    token: settled ? `${db.sig}|${wal === 'missing' ? 'missing' : wal.sig}` : null
  }
}

function saveCacheSnapshot(
  req: OrcaJournalDiscoverRequest,
  before: SqliteFileStamp,
  entries: Map<string, CachedJournalStateEntry>,
  rows: OrcaJournalDiscoveryRow[]
): void {
  discoveryCache.delete(req.dbPath)
  if (entries.size > MAX_CACHED_SESSIONS) {
    return
  }
  const after = before.token !== null ? readSqliteFileStamp(req.dbPath) : null
  discoveryCache.set(req.dbPath, {
    dbIdentity: before.dbIdentity,
    fileStampToken: after !== null && after.token === before.token ? before.token : null,
    folderWorkspacePathsById: cloneRecord(req.folderWorkspacePathsById),
    taskFolderRootsByWorkspaceId: cloneRecord(req.taskFolderRootsByWorkspaceId),
    entries,
    rows
  })
  let totalSessions = 0
  for (const item of discoveryCache.values()) {
    totalSessions += item.entries.size
  }
  while (discoveryCache.size > MAX_CACHED_DBS || totalSessions > MAX_CACHED_SESSIONS) {
    const oldest = discoveryCache.entries().next().value
    if (!oldest) {
      break
    }
    discoveryCache.delete(oldest[0])
    totalSessions -= oldest[1].entries.size
  }
}

export function clearOrcaJournalDiscoveryCache(): void {
  discoveryCache.clear()
}

function scanJournalDiscovery(
  db: Database,
  cached: CachedJournalDiscovery | null,
  reuseQuietBeforeMs: number | undefined,
  args: DiscoverCachedArgs
): JournalScanResult {
  const { onSnapshot, isCancelled, readDirtyRows } = args
  if (!hasJournalDiscoveryTables(db)) {
    return { status: 'schema-missing' }
  }
  const forgotten = readForgottenSessionIds(db, onSnapshot)
  if (isCancelled?.()) {
    return { status: 'cancelled' }
  }
  const nextEntries = new Map<string, CachedJournalStateEntry>()
  const dirtyIds: string[] = []
  const stateStmt = db.prepare(
    `SELECT session_id, epoch, last_sequence, last_activity_at FROM journal_chat_state
     WHERE session_id > ? AND epoch IS NOT NULL AND last_sequence > 0 ORDER BY session_id LIMIT ?`
  )
  let afterSessionId = ''
  for (;;) {
    if (isCancelled?.()) {
      return { status: 'cancelled' }
    }
    const startedAt = performance.now()
    let page: unknown[]
    try {
      page = stateStmt.all(afterSessionId, STATE_PAGE_SIZE)
    } finally {
      onSnapshot(performance.now() - startedAt)
    }
    if (isCancelled?.()) {
      return { status: 'cancelled' }
    }
    for (const raw of page) {
      const rec = asRecord(raw)
      if (!rec) {
        continue
      }
      const sessionId = extractString(rec.session_id)
      const epoch = typeof rec.epoch === 'string' ? rec.epoch : null
      if (!sessionId || epoch === null || forgotten.has(sessionId)) {
        continue
      }
      const lastSequence = Math.max(0, normalizeJournalTimestamp(rec.last_sequence))
      const lastActivityAt = normalizeJournalTimestamp(rec.last_activity_at)
      const prev = cached?.entries.get(sessionId)
      const prevMtimeMs = prev?.row ? prev.row.mtimeMs : lastActivityAt
      if (
        prev &&
        reuseQuietBeforeMs !== undefined &&
        prev.epoch === epoch &&
        prev.lastSequence === lastSequence &&
        prev.lastActivityAt === lastActivityAt &&
        prevMtimeMs < reuseQuietBeforeMs &&
        lastActivityAt < reuseQuietBeforeMs
      ) {
        nextEntries.set(sessionId, prev)
        continue
      }
      // Reserve session_id order so dirty updates fill in place without re-sorting.
      nextEntries.set(sessionId, { epoch, lastSequence, lastActivityAt, row: null })
      dirtyIds.push(sessionId)
    }
    const nextAfter = page.length === STATE_PAGE_SIZE ? asRecord(page.at(-1))?.session_id : null
    if (
      typeof nextAfter !== 'string' ||
      Buffer.compare(Buffer.from(nextAfter), Buffer.from(afterSessionId)) <= 0
    ) {
      break
    }
    afterSessionId = nextAfter
  }
  if (dirtyIds.length > 0 && readDirtyRows(db, dirtyIds, nextEntries)) {
    return { status: 'cancelled' }
  }
  const rows: OrcaJournalDiscoveryRow[] = []
  for (const entry of nextEntries.values()) {
    if (entry.row) {
      rows.push(entry.row)
    }
  }
  return { status: 'ok', entries: nextEntries, rows }
}

export function discoverOrcaJournalCached(args: DiscoverCachedArgs): OrcaJournalDiscoverValue {
  const { request, isCancelled } = args
  if (isCancelled?.()) {
    return { rows: [], issues: [] }
  }
  if (!existsSync(request.dbPath)) {
    discoveryCache.delete(request.dbPath)
    return { rows: [], issues: [] }
  }
  const quietBefore =
    typeof request.reuseQuietBeforeMs === 'number' && Number.isFinite(request.reuseQuietBeforeMs)
      ? request.reuseQuietBeforeMs
      : undefined
  const stampBefore = readSqliteFileStamp(request.dbPath)
  const existing = quietBefore !== undefined ? discoveryCache.get(request.dbPath) : undefined
  const cached =
    existing &&
    stampBefore?.dbIdentity === existing.dbIdentity &&
    sameOptionalRecord(existing.folderWorkspacePathsById, request.folderWorkspacePathsById) &&
    sameOptionalRecord(existing.taskFolderRootsByWorkspaceId, request.taskFolderRootsByWorkspaceId)
      ? existing
      : null
  if (cached?.fileStampToken && stampBefore?.token === cached.fileStampToken) {
    discoveryCache.delete(request.dbPath)
    discoveryCache.set(request.dbPath, cached)
    return { rows: cached.rows.slice(), issues: [] }
  }
  try {
    const res = readOpenCodeDatabase({
      dbPath: request.dbPath,
      read: (db) => scanJournalDiscovery(db, cached, cached ? quietBefore : undefined, args)
    })
    if (res.status !== 'ok') {
      if (res.status === 'schema-missing') {
        discoveryCache.delete(request.dbPath)
      }
      return { rows: [], issues: [] }
    }
    if (stampBefore) {
      saveCacheSnapshot(request, stampBefore, res.entries, res.rows)
    } else {
      discoveryCache.delete(request.dbPath)
    }
    return { rows: res.rows.slice(), issues: [] }
  } catch (error) {
    discoveryCache.delete(request.dbPath)
    return { rows: [], issues: [openCodeDatabaseScanIssue(request.dbPath, error, 'devin')] }
  }
}
