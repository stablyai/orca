import type {
  ForeignSqliteReaderRequest,
  ForeignSqliteReaderResponse
} from './foreign-sqlite-reader-protocol'
import { readBrowserHistorySqlite } from './readers/browser-history'
import { readCursorProfile } from './readers/cursor-profile'
import { readOpenCodeBinderSessions } from './readers/opencode-binder-sessions'
import { readOpenCodePromptFailure } from './readers/opencode-prompt-failure'
import { readOpenCodeGoStoredCredential } from './readers/opencode-go-credential'
import { readCodaTranscriptFull, readCodaTranscriptTail } from './readers/coda-transcript'
import { updateCodaSessionTitle } from './readers/coda-session-title-update'
import { readCodexStateThreadInfo } from './readers/codex-state-thread-info'
import { readCodexGoneRunRollout } from './readers/codex-gone-run-rollout'
import { readCodexThreadGoalStatus } from './readers/codex-thread-goal-status'
import { readCodexStateDbBackfillInWorker } from './readers/codex-state-db-backfill'
import { readCodexStateDbIndexedThreads } from '../codex/history/index/codex-state-db'

/** Structured-clone requests may carry unknown kinds despite the static type. */
export function handleForeignSqliteReaderRequest(
  request: ForeignSqliteReaderRequest
): ForeignSqliteReaderResponse | Promise<ForeignSqliteReaderResponse> {
  // Destructuring here preserves request narrowing through kind and exhaustiveness at never.
  const { id, kind } = request
  try {
    switch (kind) {
      case 'cursorProfile':
        return { id, ok: true, value: readCursorProfile(request.dbPath) }
      case 'openCodeBinderSessions':
        return {
          id,
          ok: true,
          value: readOpenCodeBinderSessions(request.dbPath, request.cursor)
        }
      case 'openCodePromptFailure':
        return { id, ok: true, value: readOpenCodePromptFailure(request) }
      case 'openCodeGoCredential':
        return { id, ok: true, value: readOpenCodeGoStoredCredential(request.dbPath) }
      case 'codaTranscriptFull':
        return { id, ok: true, value: readCodaTranscriptFull(request.dbPath, request.sessionId) }
      case 'codaTranscriptTail':
        return {
          id,
          ok: true,
          value: readCodaTranscriptTail(
            request.dbPath,
            request.sessionId,
            request.limit,
            request.beforeOffset
          )
        }
      case 'codaSessionTitleUpdate':
        return {
          id,
          ok: true,
          value: updateCodaSessionTitle(request.dbPath, request.sessionId, request.title)
        }
      case 'codexStateThreadInfo':
        return {
          id,
          ok: true,
          value: readCodexStateThreadInfo(request.dbPath, request.threadId)
        }
      case 'codexGoneRunRollout':
        return readCodexGoneRunRollout(request).then((value) => ({ id, ok: true, value }))
      case 'codexThreadGoalStatus':
        return {
          id,
          ok: true,
          value: readCodexThreadGoalStatus(
            request.codexHomePath,
            request.sqliteHomeEnv,
            request.threadId
          )
        }
      case 'codexStateDbBackfill':
        return {
          id,
          ok: true,
          value: readCodexStateDbBackfillInWorker(request)
        }
      case 'codexStateDbIndexedThreads':
        return {
          id,
          ok: true,
          value: readCodexStateDbIndexedThreads(
            request.codexHomePath,
            request.sqliteHomeEnv,
            request.threadIds
          )
        }
      case 'browserSiteCookieSource':
        // Lazy: keeps cookie-source detection and public-suffix data out of the worker's static closure.
        return import('./readers/browser-site-cookie-source')
          .then(({ readBrowserSiteCookieSource }) =>
            readBrowserSiteCookieSource(request.site, request.nowMs)
          )
          .then(
            (source): ForeignSqliteReaderResponse => ({ id, ok: true, value: { source } }),
            (err: unknown): ForeignSqliteReaderResponse => ({
              id,
              ok: false,
              error: err instanceof Error ? err.message : String(err)
            })
          )
      case 'browserHistory':
        return {
          id,
          ok: true,
          value: readBrowserHistorySqlite(request.dbPath, request.format)
        }
    }
    return unknownKind(id, kind)
  } catch (err) {
    return {
      id,
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

// never makes new unhandled request kinds a compile error.
function unknownKind(id: number, kind: never): ForeignSqliteReaderResponse {
  return {
    id,
    ok: false,
    error: `Unknown foreign SQLite reader kind: ${String(kind)}`
  }
}
