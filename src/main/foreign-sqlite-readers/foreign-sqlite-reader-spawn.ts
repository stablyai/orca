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
import type { BrowserHistorySource, InstalledHistoryRead } from './browser-history-source'
import type { CursorDesktopProfileReadResult } from './cursor-profile-result'
import { ForeignSqliteReaderClient } from './foreign-sqlite-reader-client'
import { ForeignSqliteReaderLane } from './foreign-sqlite-reader-lane'
import { FOREIGN_SQLITE_READER_ENTRY_FILENAME } from './foreign-sqlite-reader-entry-path'
import type { BinderSessionRow, OpenCodeSessionCursor } from './opencode-binder-sessions-result'
import type { OpenCodeGoStoredCredentialRead } from './opencode-go-credential-result'
import type {
  OpenCodePromptFailureQuery,
  OpenCodePromptFailureResult
} from './opencode-prompt-failure-result'
import type {
  CodexGoneRunRolloutRead,
  CodexStateThreadInfo
} from './foreign-sqlite-reader-protocol'
import type { CodexStateDbBackfillRead } from './codex-state-db-backfill-result'
import type { SiteCookieSourceRead } from './browser-site-cookie-source-result'
import type { HermesSubagentsQuery, HermesSubagentsReadResult } from './hermes-subagents-result'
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

export function readCursorDesktopProfile(dbPath: string): Promise<CursorDesktopProfileReadResult> {
  return sharedClient.readCursorProfile(dbPath)
}

export function readOpenCodeGoCredential(dbPath: string): Promise<OpenCodeGoStoredCredentialRead> {
  return sharedClient.readOpenCodeGoCredential(dbPath)
}

export function readOpenCodePromptFailure(
  query: OpenCodePromptFailureQuery
): Promise<OpenCodePromptFailureResult> {
  // Prompt recovery holds the prompt lock. All disk access must fit the reader's deadline.
  return sharedClient.readOpenCodePromptFailure(query)
}

export function readCodexStateThreadInfoFromWorker(
  dbPath: string,
  threadId: string
): Promise<CodexStateThreadInfo> {
  return sharedClient.readCodexStateThreadInfo(dbPath, threadId)
}

export function readCodexGoneRunRolloutFromWorker(
  codexHomePath: string,
  sqliteHomeEnv: string | null,
  threadId: string
): Promise<CodexGoneRunRolloutRead> {
  return sharedClient.readCodexGoneRunRollout({ codexHomePath, sqliteHomeEnv, threadId })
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

// Its own lane, made on the first move: most hosts never adopt a moved Codex thread.
let adoptLane: ForeignSqliteReaderLane<boolean> | null = null

/** Sets a moved Codex thread's provider to the home's own, in the worker: an open can wait on a
 *  WAL rebuild or a busy writer. */
export function adoptCodexThreadProviderInWorker(request: {
  codexHomePath: string
  sqliteHomeEnv: string | null
  threadId: string
  rolloutPath: string | null
}): Promise<boolean> {
  adoptLane ??= new ForeignSqliteReaderLane(
    'codexThreadProviderAdopt',
    (value: unknown) => (typeof value === 'boolean' ? value : null),
    () => false,
    ForeignSqliteReaderLane.settingsFactory({ workerFactory: defaultWorkerFactory })(
      'codexThreadProviderAdopt'
    )
  )
  return adoptLane.read(JSON.stringify(request), (id) => ({
    id,
    kind: 'codexThreadProviderAdopt',
    ...request
  }))
}

export function readForeignBrowserHistory(
  dbPath: string,
  format: BrowserHistorySqliteFormat,
  fileIdentity?: BrowserHistorySource,
  installed?: InstalledHistoryRead
): Promise<BrowserHistorySqliteReadResult> {
  return sharedClient.readBrowserHistory(dbPath, format, fileIdentity, installed)
}

/** Reads cookie hosts and times only, never values; Safari is never read. */
export function readForeignBrowserSiteCookieSource(
  site: string,
  nowMs: number
): Promise<SiteCookieSourceRead | null> {
  return sharedClient.readBrowserSiteCookieSource(site, nowMs)
}

/** Return oldest-first rows after cursor; unreadable or unavailable readers answer []. */
export function readOpenCodeBinderSessions(
  dbPath: string,
  cursor: OpenCodeSessionCursor
): Promise<BinderSessionRow[]> {
  return sharedClient.readOpenCodeBinderSessions(dbPath, cursor)
}

export function readHermesSubagentsFromWorker(
  query: HermesSubagentsQuery
): Promise<HermesSubagentsReadResult> {
  return sharedClient.readHermesSubagents(query)
}
