import type { WorkerThreadFactory } from '../worker-threads/worker-thread-transport'
import { parseWslUncPath } from '../../shared/file-access/wsl-paths'
import type { ForeignSqliteReaderLane } from './foreign-sqlite-reader-lane'
import {
  buildForeignSqliteReaderLanes,
  type ForeignSqliteReaderLanes
} from './foreign-sqlite-reader-lanes'
import type { CodexStateDbBackfillRead } from './codex-state-db-backfill-result'
import type { CodexStateDbIndexedThreadsResult } from '../codex/history/index/codex-state-db'
import type { BrowserHistorySqliteReadResult } from './browser-history-result'
import type { SiteCookieSourceRead } from './browser-site-cookie-source-result'
import type { CursorDesktopProfileReadResult } from './cursor-profile-result'
import type { BinderSessionRow, OpenCodeSessionCursor } from './opencode-binder-sessions-result'
import type { OpenCodeGoStoredCredentialRead } from './opencode-go-credential-result'
import type {
  OpenCodePromptFailureQuery,
  OpenCodePromptFailureResult
} from './opencode-prompt-failure-result'
import type { CodaTranscriptFullResult, CodaTranscriptTailResult } from './coda-transcript-result'
import type { CodaTitleUpdateResult } from './coda-transcript-result'
import type {
  CodexStateThreadInfo,
  ForeignSqliteReaderKind
} from './foreign-sqlite-reader-protocol'

export class ForeignSqliteReaderClient {
  private readonly lanes: ForeignSqliteReaderLanes
  private indexedThreadsSeq = 0

  constructor(options: {
    workerFactory: WorkerThreadFactory
    log?: (message: string) => void
    timeoutMs?: number
    idleTeardownMs?: Partial<Record<ForeignSqliteReaderKind, number>>
  }) {
    this.lanes = buildForeignSqliteReaderLanes(options)
  }

  readCursorProfile(dbPath: string): Promise<CursorDesktopProfileReadResult> {
    return this.lanes.cursorProfile.read(dbPath, (id) => ({
      id,
      kind: 'cursorProfile',
      dbPath
    }))
  }

  /** Return oldest-first sessions after cursor, or [] if the worker cannot answer. */
  readOpenCodeBinderSessions(
    dbPath: string,
    cursor: OpenCodeSessionCursor
  ): Promise<BinderSessionRow[]> {
    return this.readOpenCodeBinderSessionsWithStatus(dbPath, cursor).then((result) => result.value)
  }

  readOpenCodeBinderSessionsWithStatus(
    dbPath: string,
    cursor: OpenCodeSessionCursor
  ): Promise<{ ok: boolean; value: BinderSessionRow[] }> {
    // A restarted poll must not deduplicate against an older cursor still in flight.
    const key = JSON.stringify([dbPath, cursor.ms, cursor.id])
    return this.lanes.openCodeBinderSessions.readWithStatus(key, (id) => ({
      id,
      kind: 'openCodeBinderSessions',
      dbPath,
      cursor: { ms: cursor.ms, id: cursor.id }
    }))
  }

  dispose(): void {
    for (const lane of Object.values(this.lanes)) {
      lane.dispose()
    }
  }

  readCodexStateThreadInfo(dbPath: string, threadId: string): Promise<CodexStateThreadInfo> {
    return this.lanes.codexStateThreadInfo.read(JSON.stringify([dbPath, threadId]), (id) => ({
      id,
      kind: 'codexStateThreadInfo',
      dbPath,
      threadId
    }))
  }

  readCodexThreadGoalStatus(
    codexHomePath: string,
    sqliteHomeEnv: string | null,
    threadId: string
  ): Promise<string | null> {
    const key = JSON.stringify([codexHomePath, sqliteHomeEnv, threadId])
    return this.lanes.codexThreadGoalStatus
      .read(key, (id) => ({
        id,
        kind: 'codexThreadGoalStatus',
        codexHomePath,
        sqliteHomeEnv,
        threadId
      }))
      .then((result) => result.status)
  }

  /** Null when the worker did not answer (timeout, crash); a read error is an 'unreadable' status. */
  readCodexStateDbBackfill(
    request: { codexHomePath: string; sqliteHomeEnv: string | null; countSessions: boolean },
    generation: number
  ): Promise<CodexStateDbBackfillRead | null> {
    // The generation keeps a read started after a forget from joining an older one in flight.
    const key = JSON.stringify([request, generation])
    const lane = parseWslUncPath(request.codexHomePath)
      ? this.lanes.codexStateDbBackfillWsl
      : this.lanes.codexStateDbBackfillHost
    return lane
      .readWithStatus(key, (id) => ({ id, kind: 'codexStateDbBackfill', ...request }))
      .then((result) => (result.ok ? result.value : null))
  }

  /** Null when the worker did not answer (timeout, crash). */
  readCodexStateDbIndexedThreads(request: {
    codexHomePath: string
    sqliteHomeEnv: string | null
    threadIds: readonly string[]
  }): Promise<CodexStateDbIndexedThreadsResult | null> {
    // Unique key avoids stringifying large threadId arrays or coalescing distinct heal passes.
    const key = `${request.codexHomePath}\0${++this.indexedThreadsSeq}`
    const lane = parseWslUncPath(request.codexHomePath)
      ? this.lanes.codexStateDbIndexedThreadsWsl
      : this.lanes.codexStateDbIndexedThreadsHost
    return lane
      .readWithStatus(key, (id) => ({ id, kind: 'codexStateDbIndexedThreads', ...request }))
      .then((result) => (result.ok ? result.value : null))
  }

  /** Typed lane access for the coda and browser reader helpers. */
  get codaTranscriptFullLane(): ForeignSqliteReaderLane<CodaTranscriptFullResult> {
    return this.lanes.codaTranscriptFull
  }
  get codaTranscriptTailLane(): ForeignSqliteReaderLane<CodaTranscriptTailResult> {
    return this.lanes.codaTranscriptTail
  }
  get codaSessionTitleUpdateLane(): ForeignSqliteReaderLane<CodaTitleUpdateResult> {
    return this.lanes.codaSessionTitleUpdate
  }
  get browserHistoryLane(): ForeignSqliteReaderLane<BrowserHistorySqliteReadResult> {
    return this.lanes.browserHistory
  }
  get browserSiteCookieSourceLane(): ForeignSqliteReaderLane<SiteCookieSourceRead> {
    return this.lanes.browserSiteCookieSource
  }

  readOpenCodeGoCredential(dbPath: string): Promise<OpenCodeGoStoredCredentialRead> {
    return this.lanes.openCodeGoCredential.read(dbPath, (id) => ({
      id,
      kind: 'openCodeGoCredential',
      dbPath
    }))
  }

  readOpenCodePromptFailure(
    query: OpenCodePromptFailureQuery
  ): Promise<OpenCodePromptFailureResult> {
    const key = JSON.stringify([query.dbPath, query.sessionId, query.startedAt, query.failedAt])
    return this.lanes.openCodePromptFailure.read(key, (id) => ({
      id,
      kind: 'openCodePromptFailure',
      ...query
    }))
  }
}
