import { existsSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import type { Worker } from 'node:worker_threads'
import { spawnWorkerThread } from '../worker-threads/worker-thread-spawn'
import { currentWorkerEntryLayout } from '../worker-threads/worker-thread-entry-path'
import type {
  BrowserHistorySqliteFormat,
  BrowserHistorySqliteReadResult
} from './browser-history-result'
import type { CursorDesktopProfileReadResult } from './cursor-profile-result'
import { ForeignSqliteReaderClient } from './foreign-sqlite-reader-client'
import { ForeignSqliteReaderLane } from './foreign-sqlite-reader-lane'
import {
  parseOpenCodeSharedStoreReply,
  type CodexStateThreadInfo,
  type OpenCodeSharedStoreReply
} from './foreign-sqlite-reader-protocol'
import type { OpenCodeSharedStoreOp } from './readers/opencode-shared-store-ops'
import type { OpenCodeCapturedCredential } from '../managed-data-accounts/credential-capture'
import { resolveForeignSqliteReaderEntryPath } from './foreign-sqlite-reader-entry-path'
import type { BinderSessionRow, OpenCodeSessionCursor } from './opencode-binder-sessions-result'
import type { OpenCodeGoStoredCredentialRead } from './opencode-go-credential-result'
import type {
  OpenCodePromptFailureQuery,
  OpenCodePromptFailureResult
} from './opencode-prompt-failure-result'
import type { CodexStateDbBackfillRead } from './codex-state-db-backfill-result'
import type { SiteCookieSourceRead } from './browser-site-cookie-source-result'
import type { CodexStateDbIndexedThreadsResult } from '../codex/history/index/codex-state-db'

function defaultWorkerFactory(): Worker {
  const workerPath = resolveForeignSqliteReaderEntryPath(currentWorkerEntryLayout(__dirname))
  if (!existsSync(workerPath)) {
    throw new Error(`Foreign SQLite reader entry not found: ${workerPath}`)
  }
  return spawnWorkerThread(workerPath, { name: 'orca-foreign-sqlite-reader' })
}

const sharedWorkerOptions = { workerFactory: defaultWorkerFactory }
const sharedClient = new ForeignSqliteReaderClient(sharedWorkerOptions)
const openCodeSharedStoreLane = new ForeignSqliteReaderLane<OpenCodeSharedStoreReply>(
  'openCodeSharedStore',
  parseOpenCodeSharedStoreReply,
  () => ({ ok: false, error: 'OpenCode shared credential store worker failed.' }),
  {
    ...sharedWorkerOptions,
    log: (m) => console.warn(m),
    timeoutMs: 10_000,
    idleTeardownMs: 30_000
  }
)
let openCodeSharedStoreSeq = 0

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
    if (
      error instanceof Error &&
      'code' in error &&
      (error.code === 'ENOENT' || error.code === 'ENOTDIR')
    ) {
      return 'missing'
    }
    return null
  }
}

async function readSqliteTripletStamp(dbPath: string): Promise<SqliteTripletStamp> {
  const settledBeforeMs = Date.now() - STAMP_SETTLE_MS
  const dbStamp = await statStamp(dbPath)
  if (dbStamp === 'missing') {
    return { missing: true }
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

/** OpenCode writes this database during every session, so a stat stamp would rarely skip the worker. */
export function readOpenCodeGoCredential(
  dbPath: string,
  credentialIds?: readonly string[]
): Promise<OpenCodeGoStoredCredentialRead> {
  return sharedClient.readOpenCodeGoCredential(dbPath, credentialIds)
}

export function readOpenCodePromptFailure(
  query: OpenCodePromptFailureQuery
): Promise<OpenCodePromptFailureResult> {
  return sharedClient.readOpenCodePromptFailure(query)
}

export function readCodexStateThreadInfoFromWorker(
  dbPath: string,
  threadId: string
): Promise<CodexStateThreadInfo> {
  return sharedClient.readCodexStateThreadInfo(dbPath, threadId)
}

export function readCodexThreadGoalStatusFromWorker(
  codexHomePath: string,
  sqliteHomeEnv: string | null,
  threadId: string
): Promise<string | null> {
  return sharedClient.readCodexThreadGoalStatus(codexHomePath, sqliteHomeEnv, threadId)
}

/** Never falls back to a main-thread read: a worker that does not answer resolves null. */
export function readCodexStateDbBackfillFromWorker(
  request: { codexHomePath: string; sqliteHomeEnv: string | null; countSessions: boolean },
  generation: number
): Promise<CodexStateDbBackfillRead | null> {
  return sharedClient.readCodexStateDbBackfill(request, generation)
}

export function readCodexStateDbIndexedThreadsFromWorker(request: {
  codexHomePath: string
  sqliteHomeEnv: string | null
  threadIds: readonly string[]
}): Promise<CodexStateDbIndexedThreadsResult | null> {
  return sharedClient.readCodexStateDbIndexedThreads(request)
}

export function readForeignBrowserHistory(
  dbPath: string,
  format: BrowserHistorySqliteFormat
): Promise<BrowserHistorySqliteReadResult> {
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

type TestSharedStoreRunner = (
  op: OpenCodeSharedStoreOp
) => Promise<OpenCodeCapturedCredential[] | null> | OpenCodeCapturedCredential[] | null

let testSharedStoreRunner: TestSharedStoreRunner | undefined

export function setOpenCodeSharedStoreRunnerForTests(
  runner: TestSharedStoreRunner | undefined
): void {
  testSharedStoreRunner = runner
}

export async function runOpenCodeSharedStoreInWorker(
  payload: OpenCodeSharedStoreOp
): Promise<OpenCodeCapturedCredential[] | null> {
  if (testSharedStoreRunner) {
    return await testSharedStoreRunner(payload)
  }
  const reply = await openCodeSharedStoreLane.read(`oc:${++openCodeSharedStoreSeq}`, (id) => ({
    id,
    kind: 'openCodeSharedStore',
    payload
  }))
  if (!reply.ok) {
    throw new Error(reply.error)
  }
  return reply.rows
}
