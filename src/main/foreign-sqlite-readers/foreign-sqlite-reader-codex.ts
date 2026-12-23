import type { ForeignSqliteReaderClient } from './foreign-sqlite-reader-client'
import type { CodexStateDbBackfillRead } from './codex-state-db-backfill-result'
import type { CodexStateDbIndexedThreadsResult } from '../codex/history/index/codex-state-db'
import type { CodexStateThreadInfo } from './foreign-sqlite-reader-protocol'
import { parseWslUncPath } from '../../shared/file-access/wsl-paths'

export function readCodexStateThreadInfo(
  client: ForeignSqliteReaderClient,
  dbPath: string,
  threadId: string
): Promise<CodexStateThreadInfo> {
  return client.readCodexStateThreadInfo(dbPath, threadId)
}

export function readCodexThreadGoalStatus(
  client: ForeignSqliteReaderClient,
  codexHomePath: string,
  sqliteHomeEnv: string | null,
  threadId: string
): Promise<string | null> {
  return client.readCodexThreadGoalStatus(codexHomePath, sqliteHomeEnv, threadId)
}

/** Null when the worker did not answer (timeout, crash); a read error is an 'unreadable' status. */
export function readCodexStateDbBackfill(
  client: ForeignSqliteReaderClient,
  request: { codexHomePath: string; sqliteHomeEnv: string | null; countSessions: boolean },
  generation: number
): Promise<CodexStateDbBackfillRead | null> {
  return client.readCodexStateDbBackfill(request, generation)
}

/** Null when the worker did not answer (timeout, crash). */
export function readCodexStateDbIndexedThreads(
  client: ForeignSqliteReaderClient,
  request: {
    codexHomePath: string
    sqliteHomeEnv: string | null
    threadIds: readonly string[]
  }
): Promise<CodexStateDbIndexedThreadsResult | null> {
  return client.readCodexStateDbIndexedThreads(request)
}

export function usesWslCodexHome(codexHomePath: string): boolean {
  return parseWslUncPath(codexHomePath) !== null
}
