import { stat } from 'node:fs/promises'
import type { Worker } from 'node:worker_threads'
import { spawnWorkerThread } from '../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../worker-threads/worker-thread-entry-path'
import type {
  BrowserHistorySqliteFormat,
  BrowserHistorySqliteReadResult
} from './browser-history-result'
import type { CursorDesktopProfileReadResult } from './cursor-profile-result'
import {
  codexGoalsAbsent,
  codexStateAbsent,
  isMissingPath,
  sqliteCompanionsAbsent,
  sqliteDatabaseAbsent
} from './foreign-sqlite-presence'
import { ForeignSqliteReaderClient } from './foreign-sqlite-reader-client'
import { FOREIGN_SQLITE_READER_ENTRY_FILENAME } from './foreign-sqlite-reader-entry-path'
import type { BinderSessionRow, OpenCodeSessionCursor } from './opencode-binder-sessions-result'
import {
  openCodeGoStoredCredentialUnreadable,
  type OpenCodeGoStoredCredentialRead
} from './opencode-go-credential-result'
import {
  openCodePromptFailureUnavailable,
  type OpenCodePromptFailureQuery,
  type OpenCodePromptFailureResult
} from './opencode-prompt-failure-result'
import type { CodexStateThreadInfo } from './foreign-sqlite-reader-protocol'
import type { CodexStateDbBackfillRead } from './codex-state-db-backfill-result'
import type { SiteCookieSourceRead } from './browser-site-cookie-source-result'
import type { CodexStateDbIndexedThreadsResult } from '../codex/history/index/codex-state-db'

function defaultWorkerFactory(): Worker {
  const workerPath = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    FOREIGN_SQLITE_READER_ENTRY_FILENAME
  )
  return spawnWorkerThread(workerPath, { name: 'orca-foreign-sqlite-reader' })
}

const sharedClient = new ForeignSqliteReaderClient({
  workerFactory: defaultWorkerFactory
})

const lastCursorProfileByPath = new Map<
  string,
  {
    stamp: string
    result: Extract<CursorDesktopProfileReadResult, { status: 'ok' }>
  }
>()
const lastEmptyOpenCodeBinderStampByPath = new Map<string, string>()
// A write landing in the same coarse mtime tick as the stat (WAL reset rewriting in
// place at the same size, journal-mode page overwrites, FAT's 2s resolution, or
// ino === 0 platforms) can leave an identical stamp, so a stamp is only trusted once
// every file has been quiet for longer than the coarsest timestamp granularity.
const STAMP_SETTLE_MS = 3_000

type StatStamp = { token: string; newestMs: number } | 'missing' | null
type SqliteTripletStamp =
  | { missing: true }
  | { missing: false; token: string | null; settled: boolean }

async function statStamp(path: string): Promise<StatStamp> {
  try {
    const info = await stat(path)
    return {
      token: `${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`,
      newestMs: Math.max(info.mtimeMs, info.ctimeMs)
    }
  } catch (error) {
    if (isMissingPath(error)) {
      return 'missing'
    }
    return null
  }
}

async function readSqliteTripletStamp(dbPath: string): Promise<SqliteTripletStamp> {
  const settledBeforeMs = Date.now() - STAMP_SETTLE_MS
  const dbStamp = await statStamp(dbPath)
  if (dbStamp === 'missing') {
    return (await sqliteCompanionsAbsent(dbPath))
      ? { missing: true }
      : { missing: false, token: null, settled: false }
  }
  if (dbStamp === null) {
    return { missing: false, token: null, settled: false }
  }
  const [walStamp, journalStamp] = await Promise.all([
    statStamp(`${dbPath}-wal`),
    statStamp(`${dbPath}-journal`)
  ])
  if (walStamp === null || journalStamp === null) {
    return { missing: false, token: null, settled: false }
  }
  const stamps = [dbStamp, walStamp, journalStamp]
  const tokens = stamps.map((entry) => (entry === 'missing' ? 'missing' : entry.token))
  return {
    missing: false,
    token: tokens.join('|'),
    settled: stamps.every((entry) => entry === 'missing' || entry.newestMs < settledBeforeMs)
  }
}

export async function readCursorDesktopProfile(
  dbPath: string
): Promise<CursorDesktopProfileReadResult> {
  // Skip absent or unchanged Cursor DBs before waking a worker on every rate-limit poll.
  const triplet = await readSqliteTripletStamp(dbPath)
  if (triplet.missing) {
    lastCursorProfileByPath.delete(dbPath)
    return { status: 'missing' }
  }
  if (triplet.token !== null) {
    const cached = lastCursorProfileByPath.get(dbPath)
    if (cached && cached.stamp === triplet.token) {
      return cached.result
    }
  }
  const result = await sharedClient.readCursorProfile(dbPath)
  if (result.status === 'ok' && triplet.token !== null && triplet.settled) {
    lastCursorProfileByPath.set(dbPath, { stamp: triplet.token, result })
  } else {
    lastCursorProfileByPath.delete(dbPath)
  }
  return result
}

export async function readOpenCodeGoCredential(
  dbPath: string
): Promise<OpenCodeGoStoredCredentialRead> {
  if (await sqliteDatabaseAbsent(dbPath)) {
    // A listed credential DB disappearing is a failed read and must still withhold the env key.
    return openCodeGoStoredCredentialUnreadable()
  }
  return sharedClient.readOpenCodeGoCredential(dbPath)
}

export async function readOpenCodePromptFailure(
  query: OpenCodePromptFailureQuery
): Promise<OpenCodePromptFailureResult> {
  if (await sqliteDatabaseAbsent(query.dbPath)) {
    return openCodePromptFailureUnavailable()
  }
  return sharedClient.readOpenCodePromptFailure(query)
}

export async function readCodexStateThreadInfoFromWorker(
  dbPath: string,
  threadId: string
): Promise<CodexStateThreadInfo> {
  if (await sqliteDatabaseAbsent(dbPath)) {
    return { ok: true, rolloutPath: null, children: [] }
  }
  return sharedClient.readCodexStateThreadInfo(dbPath, threadId)
}

export async function readCodexThreadGoalStatusFromWorker(
  codexHomePath: string,
  sqliteHomeEnv: string | null,
  threadId: string
): Promise<string | null> {
  if (await codexGoalsAbsent(codexHomePath, sqliteHomeEnv)) {
    return null
  }
  return sharedClient.readCodexThreadGoalStatus(codexHomePath, sqliteHomeEnv, threadId)
}

/** Never falls back to a main-thread read: a worker that does not answer resolves null. */
export async function readCodexStateDbBackfillFromWorker(
  request: { codexHomePath: string; sqliteHomeEnv: string | null; countSessions: boolean },
  generation: number
): Promise<CodexStateDbBackfillRead | null> {
  if (await codexStateAbsent(request)) {
    return { status: { kind: 'missing' }, pending: request.countSessions ? 'not-pending' : null }
  }
  return sharedClient.readCodexStateDbBackfill(request, generation)
}

export async function readCodexStateDbIndexedThreadsFromWorker(request: {
  codexHomePath: string
  sqliteHomeEnv: string | null
  threadIds: readonly string[]
}): Promise<CodexStateDbIndexedThreadsResult | null> {
  if (await codexStateAbsent(request)) {
    return { kind: 'missing' }
  }
  return sharedClient.readCodexStateDbIndexedThreads(request)
}

export async function readForeignBrowserHistory(
  dbPath: string,
  format: BrowserHistorySqliteFormat
): Promise<BrowserHistorySqliteReadResult> {
  if (await sqliteDatabaseAbsent(dbPath)) {
    return { status: 'missing' }
  }
  return sharedClient.readBrowserHistory(dbPath, format)
}

/** Reads cookie hosts and times only, never values; Safari is never read. */
export function readForeignBrowserSiteCookieSource(
  site: string,
  nowMs: number
): Promise<SiteCookieSourceRead | null> {
  return sharedClient.readBrowserSiteCookieSource(site, nowMs)
}

/** Return oldest-first rows after cursor; unreadable or unavailable readers answer []. */
export async function readOpenCodeBinderSessions(
  dbPath: string,
  cursor: OpenCodeSessionCursor
): Promise<BinderSessionRow[]> {
  // Skip absent or unchanged stores before waking a worker on every binder poll.
  const triplet = await readSqliteTripletStamp(dbPath)
  if (triplet.missing) {
    lastEmptyOpenCodeBinderStampByPath.delete(dbPath)
    return []
  }
  const stamp = triplet.token !== null ? `${triplet.token}|${cursor.ms}|${cursor.id}` : null
  if (stamp !== null && lastEmptyOpenCodeBinderStampByPath.get(dbPath) === stamp) {
    return []
  }
  const result = await sharedClient.readOpenCodeBinderSessionsWithStatus(dbPath, cursor)
  if (result.ok && result.value.length === 0 && stamp !== null && triplet.settled) {
    lastEmptyOpenCodeBinderStampByPath.set(dbPath, stamp)
  } else {
    lastEmptyOpenCodeBinderStampByPath.delete(dbPath)
  }
  return result.value
}
