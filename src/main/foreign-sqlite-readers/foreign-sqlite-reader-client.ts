import * as rollout from './codex-rollout-path-result'
import { parseWslUncPath } from '../../shared/file-access/wsl-paths'
import * as presence from './foreign-sqlite-presence'
import { ForeignSqliteReaderLane, whenAbsent } from './foreign-sqlite-reader-lane'
import * as backfill from './codex-state-db-backfill-result'
import type { CodexStateDbIndexedThreadsResult } from '../codex/history/index/codex-state-db'
import * as browserHistory from './browser-history-result'
import * as cookieSource from './browser-site-cookie-source-result'
import * as cursorProfile from './cursor-profile-result'
import * as binderSessions from './opencode-binder-sessions-result'
import * as protocol from './foreign-sqlite-reader-protocol'
import * as goCredential from './opencode-go-credential-result'
import * as promptFailure from './opencode-prompt-failure-result'

// Foreign SQLite opens can block on WAL rebuilds; isolate each reader so slow databases cannot stall main or peers.

export class ForeignSqliteReaderClient {
  private readonly codexRolloutPath: ForeignSqliteReaderLane<rollout.CodexRolloutPathResult>
  private readonly cursorProfile: ForeignSqliteReaderLane<cursorProfile.CursorDesktopProfileReadResult>
  private readonly openCodeBinderSessions: ForeignSqliteReaderLane<
    binderSessions.BinderSessionRow[]
  >
  private readonly openCodePromptFailure: ForeignSqliteReaderLane<promptFailure.OpenCodePromptFailureResult>
  private readonly openCodeGoCredential: ForeignSqliteReaderLane<goCredential.OpenCodeGoStoredCredentialRead>
  private readonly codexStateThreadInfo: ForeignSqliteReaderLane<protocol.CodexStateThreadInfo>
  private readonly codexGoneRunRollout: ForeignSqliteReaderLane<protocol.CodexGoneRunRolloutRead>
  private readonly codexThreadGoalStatus: ForeignSqliteReaderLane<protocol.CodexThreadGoalStatusRead>
  // Separate lanes (and workers): one hung 9P read must not queue host-home reads behind it.
  private readonly codexStateDbBackfillWsl: ForeignSqliteReaderLane<backfill.CodexStateDbBackfillRead>
  private readonly codexStateDbBackfillHost: ForeignSqliteReaderLane<backfill.CodexStateDbBackfillRead>
  private readonly codexStateDbIndexedThreadsWsl: ForeignSqliteReaderLane<CodexStateDbIndexedThreadsResult>
  private readonly codexStateDbIndexedThreadsHost: ForeignSqliteReaderLane<CodexStateDbIndexedThreadsResult>
  private readonly browserHistory: ForeignSqliteReaderLane<browserHistory.BrowserHistorySqliteReadResult>
  private readonly browserSiteCookieSource: ForeignSqliteReaderLane<cookieSource.SiteCookieSourceRead>
  private indexedThreadsSeq = 0

  constructor(options: Parameters<typeof ForeignSqliteReaderLane.settingsFactory>[0]) {
    const settings = ForeignSqliteReaderLane.settingsFactory(options)
    this.codexRolloutPath = new ForeignSqliteReaderLane(
      'codexRolloutPath',
      rollout.parseCodexRolloutPathResult,
      () => ({ path: null }),
      settings('codexRolloutPath')
    )
    this.cursorProfile = new ForeignSqliteReaderLane(
      'cursorProfile',
      cursorProfile.parseCursorProfileReadResult,
      cursorProfile.cursorProfileReadFailure,
      settings('cursorProfile')
    )
    this.openCodeBinderSessions = new ForeignSqliteReaderLane(
      'openCodeBinderSessions',
      binderSessions.parseOpenCodeBinderSessions,
      binderSessions.openCodeBinderSessionsFailure,
      settings('openCodeBinderSessions')
    )
    this.openCodePromptFailure = new ForeignSqliteReaderLane(
      'openCodePromptFailure',
      promptFailure.parseOpenCodePromptFailureResult,
      promptFailure.openCodePromptFailureUnavailable,
      { ...settings('openCodePromptFailure'), deadlineIncludesQueue: true }
    )
    // A failed read must stay distinct from absence: it withholds OPENCODE_API_KEY.
    this.openCodeGoCredential = new ForeignSqliteReaderLane(
      'openCodeGoCredential',
      goCredential.parseOpenCodeGoStoredCredential,
      goCredential.openCodeGoStoredCredentialUnreadable,
      settings('openCodeGoCredential')
    )
    this.codexStateThreadInfo = new ForeignSqliteReaderLane(
      'codexStateThreadInfo',
      protocol.parseCodexStateThreadInfo,
      () => ({ ok: false, error: 'Could not read Codex state database.' }),
      settings('codexStateThreadInfo')
    )
    this.codexThreadGoalStatus = new ForeignSqliteReaderLane(
      'codexThreadGoalStatus',
      protocol.parseCodexThreadGoalStatus,
      () => ({ status: null }),
      { ...settings('codexThreadGoalStatus'), deadlineIncludesQueue: true }
    )
    this.codexGoneRunRollout = new ForeignSqliteReaderLane(
      'codexGoneRunRollout',
      protocol.parseCodexGoneRunRolloutRead,
      () => ({ status: 'unavailable' }),
      { ...settings('codexGoneRunRollout'), deadlineIncludesQueue: true }
    )
    const backfillLane = () =>
      new ForeignSqliteReaderLane(
        'codexStateDbBackfill',
        backfill.parseCodexStateDbBackfillRead,
        backfill.codexStateDbBackfillReadFailure,
        settings('codexStateDbBackfill')
      )
    this.codexStateDbBackfillWsl = backfillLane()
    this.codexStateDbBackfillHost = backfillLane()
    const indexedThreadsLane = () =>
      new ForeignSqliteReaderLane(
        'codexStateDbIndexedThreads',
        backfill.parseCodexStateDbIndexedThreadsRead,
        backfill.codexStateDbIndexedThreadsReadFailure,
        settings('codexStateDbIndexedThreads')
      )
    this.codexStateDbIndexedThreadsWsl = indexedThreadsLane()
    this.codexStateDbIndexedThreadsHost = indexedThreadsLane()
    this.browserHistory = new ForeignSqliteReaderLane(
      'browserHistory',
      browserHistory.parseBrowserHistoryReadResult,
      browserHistory.browserHistoryReadFailure,
      settings('browserHistory')
    )
    this.browserSiteCookieSource = new ForeignSqliteReaderLane(
      'browserSiteCookieSource',
      cookieSource.parseSiteCookieSourceRead,
      cookieSource.siteCookieSourceReadFailure,
      settings('browserSiteCookieSource')
    )
  }

  async readCodexRolloutPath(codexHome: string, threadId: string): Promise<string | null> {
    const sqliteHomeEnv = parseWslUncPath(codexHome)
      ? null
      : (process.env.CODEX_SQLITE_HOME ?? null)
    const result = await this.codexRolloutPath.readWithStatus(
      JSON.stringify([codexHome, threadId, sqliteHomeEnv]),
      (id) => ({ id, kind: 'codexRolloutPath', codexHome, threadId, sqliteHomeEnv })
    )
    if (!result.ok) {
      throw new Error('Codex rollout index is unavailable')
    }
    return result.value.path
  }

  readCursorProfile(dbPath: string): Promise<cursorProfile.CursorDesktopProfileReadResult> {
    return this.cursorProfile.read(
      dbPath,
      (id) => ({ id, kind: 'cursorProfile', dbPath }),
      () => presence.probeCursorProfile(dbPath)
    )
  }

  /** Return oldest-first sessions after cursor, or [] if the worker cannot answer. */
  readOpenCodeBinderSessions(
    dbPath: string,
    cursor: binderSessions.OpenCodeSessionCursor
  ): Promise<binderSessions.BinderSessionRow[]> {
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
    this.codexRolloutPath.dispose()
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
  }

  readCodexStateThreadInfo(
    dbPath: string,
    threadId: string
  ): Promise<protocol.CodexStateThreadInfo> {
    return this.codexStateThreadInfo.read(
      JSON.stringify([dbPath, threadId]),
      (id) => ({ id, kind: 'codexStateThreadInfo', dbPath, threadId }),
      whenAbsent<protocol.CodexStateThreadInfo>(() => presence.sqliteDatabaseAbsent(dbPath), {
        ok: true,
        rolloutPath: null,
        children: []
      })
    )
  }

  readCodexGoneRunRollout(
    query: protocol.CodexGoneRunRolloutQuery
  ): Promise<protocol.CodexGoneRunRolloutRead> {
    const key = JSON.stringify([query.codexHomePath, query.sqliteHomeEnv, query.threadId])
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
  ): Promise<backfill.CodexStateDbBackfillRead | null> {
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

  readOpenCodeGoCredential(dbPath: string): Promise<goCredential.OpenCodeGoStoredCredentialRead> {
    return this.openCodeGoCredential.read(
      dbPath,
      (id) => ({ id, kind: 'openCodeGoCredential', dbPath }),
      // A listed DB disappearing must still withhold the environment key.
      whenAbsent(
        () => presence.sqliteDatabaseAbsent(dbPath),
        goCredential.openCodeGoStoredCredentialUnreadable()
      )
    )
  }

  readOpenCodePromptFailure(
    query: promptFailure.OpenCodePromptFailureQuery
  ): Promise<promptFailure.OpenCodePromptFailureResult> {
    const key = JSON.stringify([query.dbPath, query.sessionId, query.startedAt, query.failedAt])
    return this.openCodePromptFailure.read(key, (id) => ({
      id,
      kind: 'openCodePromptFailure',
      ...query
    }))
  }

  readBrowserHistory(
    dbPath: string,
    format: browserHistory.BrowserHistorySqliteFormat
  ): Promise<browserHistory.BrowserHistorySqliteReadResult> {
    const key = JSON.stringify([format, dbPath])
    return this.browserHistory.read(
      key,
      (id) => ({ id, kind: 'browserHistory', dbPath, format }),
      whenAbsent(() => presence.sqliteDatabaseAbsent(dbPath), { status: 'missing' })
    )
  }

  /** Null when the worker could not answer, so callers don't remember a failure as "no source". */
  readBrowserSiteCookieSource(
    site: string,
    nowMs: number
  ): Promise<cookieSource.SiteCookieSourceRead | null> {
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
