import { parseWslUncPath } from '../../shared/file-access/wsl-paths'
import * as presence from './foreign-sqlite-presence'
import { ForeignSqliteReaderLane, whenAbsent } from './foreign-sqlite-reader-lane'
import {
  codexStateDbBackfillReadFailure,
  codexStateDbIndexedThreadsReadFailure,
  parseCodexStateDbBackfillRead,
  parseCodexStateDbIndexedThreadsRead,
  type CodexStateDbBackfillRead
} from './codex-state-db-backfill-result'
import type { CodexStateDbIndexedThreadsResult } from '../codex/history/index/codex-state-db'
import {
  browserHistoryCountResult,
  browserHistoryReadFailure,
  parseBrowserHistoryReadResult,
  type BrowserHistorySqliteFormat,
  type BrowserHistoryWorkerResult
} from './browser-history-result'
import type { BrowserHistorySource, BrowserHistoryReadScope } from './browser-history-source'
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
  parseCodexGoneRunRolloutRead,
  type CodexGoneRunRolloutRead,
  type CodexGoneRunRolloutQuery,
  parseCodexStateThreadInfo,
  parseCodexThreadGoalStatus,
  type CodexStateThreadInfo,
  type CodexThreadGoalStatusRead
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
import {
  hermesSubagentsReadFailure,
  parseHermesSubagentsReadResult,
  type HermesSubagentsQuery,
  type HermesSubagentsReadResult
} from './hermes-subagents-result'

// Foreign SQLite opens can block on WAL rebuilds; isolate each reader so slow databases cannot stall main or peers.

export class ForeignSqliteReaderClient {
  private readonly cursorProfile: ForeignSqliteReaderLane<CursorDesktopProfileReadResult>
  private readonly openCodeBinderSessions: ForeignSqliteReaderLane<BinderSessionRow[]>
  private readonly openCodePromptFailure: ForeignSqliteReaderLane<OpenCodePromptFailureResult>
  private readonly openCodeGoCredential: ForeignSqliteReaderLane<OpenCodeGoStoredCredentialRead>
  private readonly codexStateThreadInfo: ForeignSqliteReaderLane<CodexStateThreadInfo>
  private readonly codexGoneRunRollout: ForeignSqliteReaderLane<CodexGoneRunRolloutRead>
  private readonly codexThreadGoalStatus: ForeignSqliteReaderLane<CodexThreadGoalStatusRead>
  // Separate lanes (and workers): one hung 9P read must not queue host-home reads behind it.
  private readonly codexStateDbBackfillWsl: ForeignSqliteReaderLane<CodexStateDbBackfillRead>
  private readonly codexStateDbBackfillHost: ForeignSqliteReaderLane<CodexStateDbBackfillRead>
  private readonly codexStateDbIndexedThreadsWsl: ForeignSqliteReaderLane<CodexStateDbIndexedThreadsResult>
  private readonly codexStateDbIndexedThreadsHost: ForeignSqliteReaderLane<CodexStateDbIndexedThreadsResult>
  private readonly browserHistory: ForeignSqliteReaderLane<BrowserHistoryWorkerResult>
  private readonly browserSiteCookieSource: ForeignSqliteReaderLane<SiteCookieSourceRead>
  private readonly hermesSubagents: ForeignSqliteReaderLane<HermesSubagentsReadResult>
  private indexedThreadsSeq = 0
  private hermesSubagentsSeq = 0

  constructor(options: Parameters<typeof ForeignSqliteReaderLane.settingsFactory>[0]) {
    const settings = ForeignSqliteReaderLane.settingsFactory(options)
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
    this.codexGoneRunRollout = new ForeignSqliteReaderLane(
      'codexGoneRunRollout',
      parseCodexGoneRunRolloutRead,
      () => ({ status: 'unavailable' }),
      { ...settings('codexGoneRunRollout'), deadlineIncludesQueue: true }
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
    this.hermesSubagents = new ForeignSqliteReaderLane(
      'hermesSubagents',
      parseHermesSubagentsReadResult,
      hermesSubagentsReadFailure,
      settings('hermesSubagents')
    )
  }

  readCursorProfile(dbPath: string): Promise<CursorDesktopProfileReadResult> {
    return this.cursorProfile.read(
      dbPath,
      (id) => ({ id, kind: 'cursorProfile', dbPath }),
      () => presence.probeCursorProfile(dbPath)
    )
  }

  /** Return oldest-first sessions after cursor, or [] if the worker cannot answer. */
  readOpenCodeBinderSessions(
    dbPath: string,
    cursor: OpenCodeSessionCursor
  ): Promise<BinderSessionRow[]> {
    // A restarted poll must not deduplicate against an older cursor still in flight.
    const key = JSON.stringify([dbPath, cursor.ms, cursor.id])
    return this.openCodeBinderSessions.read(
      key,
      (id) => ({
        id,
        kind: 'openCodeBinderSessions',
        dbPath,
        cursor: { ms: cursor.ms, id: cursor.id }
      }),
      () => presence.probeOpenCodeBinderSessions(dbPath, cursor)
    )
  }

  dispose(): void {
    this.cursorProfile.dispose()
    this.openCodeBinderSessions.dispose()
    this.openCodePromptFailure.dispose()
    this.openCodeGoCredential.dispose()
    this.codexStateThreadInfo.dispose()
    this.codexThreadGoalStatus.dispose()
    this.codexGoneRunRollout.dispose()
    this.codexStateDbBackfillWsl.dispose()
    this.codexStateDbBackfillHost.dispose()
    this.codexStateDbIndexedThreadsWsl.dispose()
    this.codexStateDbIndexedThreadsHost.dispose()
    this.browserHistory.dispose()
    this.browserSiteCookieSource.dispose()
    this.hermesSubagents.dispose()
  }

  readCodexStateThreadInfo(dbPath: string, threadId: string): Promise<CodexStateThreadInfo> {
    return this.codexStateThreadInfo.read(
      JSON.stringify([dbPath, threadId]),
      (id) => ({ id, kind: 'codexStateThreadInfo', dbPath, threadId }),
      whenAbsent<CodexStateThreadInfo>(() => presence.sqliteDatabaseAbsent(dbPath), {
        ok: true,
        rolloutPath: null,
        children: []
      })
    )
  }

  readCodexGoneRunRollout(query: CodexGoneRunRolloutQuery): Promise<CodexGoneRunRolloutRead> {
    const { codexHomePath, sqliteHomeEnv, threadId, includeArchived } = query
    const key = JSON.stringify([codexHomePath, sqliteHomeEnv, threadId, !!includeArchived])
    return this.codexGoneRunRollout.read(key, (id) => ({
      id,
      kind: 'codexGoneRunRollout',
      ...query
    }))
  }

  readCodexThreadGoalStatus(
    codexHomePath: string,
    sqliteHomeEnv: string | null,
    threadId: string
  ): Promise<string | null> {
    const key = JSON.stringify([codexHomePath, sqliteHomeEnv, threadId])
    return this.codexThreadGoalStatus
      .read(
        key,
        (id) => ({
          id,
          kind: 'codexThreadGoalStatus',
          codexHomePath,
          sqliteHomeEnv,
          threadId
        }),
        whenAbsent(() => presence.codexGoalsAbsent(codexHomePath, sqliteHomeEnv), { status: null })
      )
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
      .readWithStatus(
        key,
        (id) => ({ id, kind: 'codexStateDbBackfill', ...request }),
        whenAbsent(() => presence.codexStateAbsent(request), {
          status: { kind: 'missing' },
          pending: request.countSessions ? 'not-pending' : null
        })
      )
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
      .readWithStatus(
        key,
        (id) => ({ id, kind: 'codexStateDbIndexedThreads', ...request }),
        whenAbsent(() => presence.codexStateAbsent(request), { kind: 'missing' })
      )
      .then((result) => (result.ok ? result.value : null))
  }

  readOpenCodeGoCredential(dbPath: string): Promise<OpenCodeGoStoredCredentialRead> {
    return this.openCodeGoCredential.read(
      dbPath,
      (id) => ({ id, kind: 'openCodeGoCredential', dbPath }),
      // A listed DB disappearing must still withhold the environment key.
      whenAbsent(
        () => presence.sqliteDatabaseAbsent(dbPath),
        openCodeGoStoredCredentialUnreadable()
      )
    )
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
    format: BrowserHistorySqliteFormat,
    fileIdentity?: BrowserHistorySource,
    scope?: BrowserHistoryReadScope
  ): Promise<BrowserHistoryWorkerResult> {
    const key = JSON.stringify([format, dbPath, fileIdentity, scope?.folderId])
    const preview = scope?.purpose === 'preview'
    // A count can join a pending import, but an import needs the complete rows.
    const importing = preview && this.browserHistory.pendingRead(key)
    if (importing) {
      return importing.then(browserHistoryCountResult)
    }
    return this.browserHistory.read(
      preview ? `count:${key}` : key,
      (id) => ({ id, kind: 'browserHistory', dbPath, format, fileIdentity, scope }),
      whenAbsent(() => presence.sqliteDatabaseAbsent(dbPath), { status: 'missing' })
    )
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

  readHermesSubagents(query: HermesSubagentsQuery): Promise<HermesSubagentsReadResult> {
    const key = `${query.dbPath}\0${query.parentSessionId}\0${++this.hermesSubagentsSeq}`
    return this.hermesSubagents.read(
      key,
      (id) => ({ id, kind: 'hermesSubagents', ...query }),
      () => presence.probeHermesSubagents(query)
    )
  }
}
