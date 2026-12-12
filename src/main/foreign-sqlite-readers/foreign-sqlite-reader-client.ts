import type { WorkerThreadFactory } from '../worker-threads/worker-thread-transport'
import { parseWslUncPath } from '../../shared/file-access/wsl-paths'
import {
  ForeignSqliteReaderLane,
  type ForeignSqliteReaderLaneSettings
} from './foreign-sqlite-reader-lane'
import {
  codexStateDbBackfillReadFailure,
  codexStateDbIndexedThreadsReadFailure,
  parseCodexStateDbBackfillRead,
  parseCodexStateDbIndexedThreadsRead,
  type CodexStateDbBackfillRead
} from './codex-state-db-backfill-result'
import type { CodexStateDbIndexedThreadsResult } from '../codex/history/index/codex-state-db'
import {
  browserHistoryReadFailure,
  parseBrowserHistoryReadResult,
  type BrowserHistorySqliteFormat,
  type BrowserHistorySqliteReadResult
} from './browser-history-result'
import {
  parseSiteCookieSourceRead,
  siteCookieSourceReadFailure,
  type SiteCookieSourceRead
} from './browser-site-cookie-source-result'
import {
  cursorProfileReadFailure,
  parseCursorProfileReadResult,
  type CursorDesktopProfileReadResult
} from './cursor-profile-result'
import {
  openCodeBinderSessionsFailure,
  parseOpenCodeBinderSessions,
  type BinderSessionRow,
  type OpenCodeSessionCursor
} from './opencode-binder-sessions-result'
import {
  parseCodexStateThreadInfo,
  parseCodexThreadGoalStatus,
  type CodexStateThreadInfo,
  type CodexThreadGoalStatusRead,
  type ForeignSqliteReaderKind
} from './foreign-sqlite-reader-protocol'
import {
  openCodeGoStoredCredentialUnreadable,
  parseOpenCodeGoStoredCredential,
  type OpenCodeGoStoredCredentialRead
} from './opencode-go-credential-result'
import {
  openCodePromptFailureUnavailable,
  parseOpenCodePromptFailureResult,
  type OpenCodePromptFailureQuery,
  type OpenCodePromptFailureResult
} from './opencode-prompt-failure-result'

// Foreign SQLite opens can block on WAL rebuilds; isolate each reader so slow databases cannot stall main or peers.

const READ_TIMEOUT_MS: Record<ForeignSqliteReaderKind, number> = {
  // Allow margin beyond observed 4–6s WAL-index rebuilds.
  cursorProfile: 10_000,
  openCodeBinderSessions: 60_000,
  openCodePromptFailure: 2_000,
  // Same WAL-rebuild margin as Cursor; the usage poll waits on this read.
  openCodeGoCredential: 10_000,
  codexStateThreadInfo: 10_000,
  codexThreadGoalStatus: 2_000,
  // Lists the home and sessions/ besides the SQLite open; a WSL home crosses a busy 9P.
  codexStateDbBackfill: 20_000,
  codexStateDbIndexedThreads: 20_000,
  // Browser History DBs can be large; allow extra time for WAL snapshot + query.
  browserHistory: 20_000,
  // Detects every browser profile and snapshots each cookie database.
  browserSiteCookieSource: 20_000
}
// Keep workers alive across nearby reads without pinning an idle isolate permanently.
const DEFAULT_IDLE_TEARDOWN_MS: Record<ForeignSqliteReaderKind, number> = {
  cursorProfile: 30_000,
  // Unchanged binder polls skip the worker via file stats, so 30s covers active bursts.
  openCodeBinderSessions: 30_000,
  openCodePromptFailure: 30_000,
  openCodeGoCredential: 30_000,
  codexStateThreadInfo: 30_000,
  codexThreadGoalStatus: 30_000,
  codexStateDbBackfill: 30_000,
  codexStateDbIndexedThreads: 30_000,
  browserHistory: 30_000,
  browserSiteCookieSource: 30_000
}
export class ForeignSqliteReaderClient {
  private readonly cursorProfile: ForeignSqliteReaderLane<CursorDesktopProfileReadResult>
  private readonly openCodeBinderSessions: ForeignSqliteReaderLane<BinderSessionRow[]>
  private readonly openCodePromptFailure: ForeignSqliteReaderLane<OpenCodePromptFailureResult>
  private readonly openCodeGoCredential: ForeignSqliteReaderLane<OpenCodeGoStoredCredentialRead>
  private readonly codexStateThreadInfo: ForeignSqliteReaderLane<CodexStateThreadInfo>
  private readonly codexThreadGoalStatus: ForeignSqliteReaderLane<CodexThreadGoalStatusRead>
  // Separate lanes (and workers): one hung 9P read must not queue host-home reads behind it.
  private readonly codexStateDbBackfillWsl: ForeignSqliteReaderLane<CodexStateDbBackfillRead>
  private readonly codexStateDbBackfillHost: ForeignSqliteReaderLane<CodexStateDbBackfillRead>
  private readonly codexStateDbIndexedThreadsWsl: ForeignSqliteReaderLane<CodexStateDbIndexedThreadsResult>
  private readonly codexStateDbIndexedThreadsHost: ForeignSqliteReaderLane<CodexStateDbIndexedThreadsResult>
  private readonly browserHistory: ForeignSqliteReaderLane<BrowserHistorySqliteReadResult>
  private readonly browserSiteCookieSource: ForeignSqliteReaderLane<SiteCookieSourceRead>
  private indexedThreadsSeq = 0

  constructor(options: {
    workerFactory: WorkerThreadFactory
    log?: (message: string) => void
    timeoutMs?: number
    idleTeardownMs?: Partial<Record<ForeignSqliteReaderKind, number>>
  }) {
    const settings = (kind: ForeignSqliteReaderKind): ForeignSqliteReaderLaneSettings => ({
      workerFactory: options.workerFactory,
      log: options.log ?? ((message: string) => console.warn(message)),
      timeoutMs: options.timeoutMs ?? READ_TIMEOUT_MS[kind],
      idleTeardownMs: options.idleTeardownMs?.[kind] ?? DEFAULT_IDLE_TEARDOWN_MS[kind]
    })
    this.cursorProfile = new ForeignSqliteReaderLane(
      'cursorProfile',
      parseCursorProfileReadResult,
      cursorProfileReadFailure,
      settings('cursorProfile')
    )
    this.openCodeBinderSessions = new ForeignSqliteReaderLane(
      'openCodeBinderSessions',
      parseOpenCodeBinderSessions,
      openCodeBinderSessionsFailure,
      settings('openCodeBinderSessions')
    )
    this.openCodePromptFailure = new ForeignSqliteReaderLane(
      'openCodePromptFailure',
      parseOpenCodePromptFailureResult,
      openCodePromptFailureUnavailable,
      { ...settings('openCodePromptFailure'), deadlineIncludesQueue: true }
    )
    // A failed read must stay distinct from absence: it withholds OPENCODE_API_KEY.
    this.openCodeGoCredential = new ForeignSqliteReaderLane(
      'openCodeGoCredential',
      parseOpenCodeGoStoredCredential,
      openCodeGoStoredCredentialUnreadable,
      settings('openCodeGoCredential')
    )
    this.codexStateThreadInfo = new ForeignSqliteReaderLane(
      'codexStateThreadInfo',
      parseCodexStateThreadInfo,
      () => ({ ok: false, error: 'Could not read Codex state database.' }),
      settings('codexStateThreadInfo')
    )
    this.codexThreadGoalStatus = new ForeignSqliteReaderLane(
      'codexThreadGoalStatus',
      parseCodexThreadGoalStatus,
      () => ({ status: null }),
      { ...settings('codexThreadGoalStatus'), deadlineIncludesQueue: true }
    )
    const backfillLane = () =>
      new ForeignSqliteReaderLane(
        'codexStateDbBackfill',
        parseCodexStateDbBackfillRead,
        codexStateDbBackfillReadFailure,
        settings('codexStateDbBackfill')
      )
    this.codexStateDbBackfillWsl = backfillLane()
    this.codexStateDbBackfillHost = backfillLane()
    const indexedThreadsLane = () =>
      new ForeignSqliteReaderLane(
        'codexStateDbIndexedThreads',
        parseCodexStateDbIndexedThreadsRead,
        codexStateDbIndexedThreadsReadFailure,
        settings('codexStateDbIndexedThreads')
      )
    this.codexStateDbIndexedThreadsWsl = indexedThreadsLane()
    this.codexStateDbIndexedThreadsHost = indexedThreadsLane()
    this.browserHistory = new ForeignSqliteReaderLane(
      'browserHistory',
      parseBrowserHistoryReadResult,
      browserHistoryReadFailure,
      settings('browserHistory')
    )
    this.browserSiteCookieSource = new ForeignSqliteReaderLane(
      'browserSiteCookieSource',
      parseSiteCookieSourceRead,
      siteCookieSourceReadFailure,
      settings('browserSiteCookieSource')
    )
  }

  readCursorProfile(dbPath: string): Promise<CursorDesktopProfileReadResult> {
    return this.cursorProfile.read(dbPath, (id) => ({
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
    return this.openCodeBinderSessions.readWithStatus(key, (id) => ({
      id,
      kind: 'openCodeBinderSessions',
      dbPath,
      cursor: { ms: cursor.ms, id: cursor.id }
    }))
  }

  dispose(): void {
    this.cursorProfile.dispose()
    this.openCodeBinderSessions.dispose()
    this.openCodePromptFailure.dispose()
    this.openCodeGoCredential.dispose()
    this.codexStateThreadInfo.dispose()
    this.codexThreadGoalStatus.dispose()
    this.codexStateDbBackfillWsl.dispose()
    this.codexStateDbBackfillHost.dispose()
    this.codexStateDbIndexedThreadsWsl.dispose()
    this.codexStateDbIndexedThreadsHost.dispose()
    this.browserHistory.dispose()
    this.browserSiteCookieSource.dispose()
  }

  readCodexStateThreadInfo(dbPath: string, threadId: string): Promise<CodexStateThreadInfo> {
    return this.codexStateThreadInfo.read(JSON.stringify([dbPath, threadId]), (id) => ({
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
    return this.codexThreadGoalStatus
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
      ? this.codexStateDbBackfillWsl
      : this.codexStateDbBackfillHost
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
      ? this.codexStateDbIndexedThreadsWsl
      : this.codexStateDbIndexedThreadsHost
    return lane
      .readWithStatus(key, (id) => ({ id, kind: 'codexStateDbIndexedThreads', ...request }))
      .then((result) => (result.ok ? result.value : null))
  }

  readOpenCodeGoCredential(dbPath: string): Promise<OpenCodeGoStoredCredentialRead> {
    return this.openCodeGoCredential.read(dbPath, (id) => ({
      id,
      kind: 'openCodeGoCredential',
      dbPath
    }))
  }

  readOpenCodePromptFailure(
    query: OpenCodePromptFailureQuery
  ): Promise<OpenCodePromptFailureResult> {
    const key = JSON.stringify([query.dbPath, query.sessionId, query.startedAt, query.failedAt])
    return this.openCodePromptFailure.read(key, (id) => ({
      id,
      kind: 'openCodePromptFailure',
      ...query
    }))
  }

  readBrowserHistory(
    dbPath: string,
    format: BrowserHistorySqliteFormat
  ): Promise<BrowserHistorySqliteReadResult> {
    const key = JSON.stringify([format, dbPath])
    return this.browserHistory.read(key, (id) => ({
      id,
      kind: 'browserHistory',
      dbPath,
      format
    }))
  }

  /** Null when the worker could not answer, so callers don't remember a failure as "no source". */
  readBrowserSiteCookieSource(site: string, nowMs: number): Promise<SiteCookieSourceRead | null> {
    return this.browserSiteCookieSource
      .readWithStatus(`${site}\u0000${nowMs}`, (id) => ({
        id,
        kind: 'browserSiteCookieSource',
        site,
        nowMs
      }))
      .then((result) => (result.ok ? result.value : null))
  }
}
