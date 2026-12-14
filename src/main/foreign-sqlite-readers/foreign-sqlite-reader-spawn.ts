import { stat } from 'node:fs/promises'
import type { Worker } from 'node:worker_threads'
import { spawnWorkerThread } from '../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../worker-threads/worker-thread-entry-path'
import type { CursorDesktopProfileReadResult } from './cursor-profile-result'
import { ForeignSqliteReaderClient } from './foreign-sqlite-reader-client'
import { FOREIGN_SQLITE_READER_ENTRY_FILENAME } from './foreign-sqlite-reader-entry-path'
import type { KiroCliCredentialsReadResult } from './kiro-cli-credentials-result'
import type { BinderSessionRow, OpenCodeSessionCursor } from './opencode-binder-sessions-result'
import type {
  OpenCodePromptFailureQuery,
  OpenCodePromptFailureResult
} from './opencode-prompt-failure-result'

function defaultWorkerFactory(): Worker {
  const workerPath = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    FOREIGN_SQLITE_READER_ENTRY_FILENAME
  )
  return spawnWorkerThread(workerPath, { name: 'orca-foreign-sqlite-reader' })
}

let sharedClient: ForeignSqliteReaderClient | null = null

function getSharedClient(): ForeignSqliteReaderClient {
  sharedClient ??= new ForeignSqliteReaderClient({ workerFactory: defaultWorkerFactory })
  return sharedClient
}

async function isDatabaseMissing(dbPath: string): Promise<boolean> {
  try {
    await stat(dbPath)
    return false
  } catch (error) {
    // 경로가 없는 경우에만 워커를 건너뛴다. 나머지 오류는 워커가 직접 열어 확인한다.
    return (
      error instanceof Error &&
      'code' in error &&
      (error.code === 'ENOENT' || error.code === 'ENOTDIR')
    )
  }
}

export function readCursorDesktopProfile(dbPath: string): Promise<CursorDesktopProfileReadResult> {
  return getSharedClient().readCursorProfile(dbPath)
}

/**
 * Read kiro-cli's stored login on the foreign SQLite reader worker.
 * @param dbPath - kiro-cli's data.sqlite3.
 * @returns `missing` without waking the worker when the database is absent, else the worker's answer.
 */
export async function readKiroCliCredentials(
  dbPath: string
): Promise<KiroCliCredentialsReadResult> {
  // Most hosts never ran kiro-cli; skip the worker on every poll for them.
  if (await isDatabaseMissing(dbPath)) {
    return { status: 'missing' }
  }
  return getSharedClient().readKiroCliCredentials(dbPath)
}

export function readOpenCodePromptFailure(
  query: OpenCodePromptFailureQuery
): Promise<OpenCodePromptFailureResult> {
  return getSharedClient().readOpenCodePromptFailure(query)
}

/** Return oldest-first rows after cursor; unreadable or unavailable readers answer []. */
export async function readOpenCodeBinderSessions(
  dbPath: string,
  cursor: OpenCodeSessionCursor
): Promise<BinderSessionRow[]> {
  if (await isDatabaseMissing(dbPath)) {
    return []
  }
  return getSharedClient().readOpenCodeBinderSessions(dbPath, cursor)
}
