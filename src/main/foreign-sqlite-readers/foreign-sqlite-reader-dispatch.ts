import type {
  ForeignSqliteReaderRequest,
  ForeignSqliteReaderResponse
} from './foreign-sqlite-reader-protocol'
import { browserHistoryCountResult } from './browser-history-result'
import { readHistoryForImport } from './readers/browser-history-preview'
import { readCursorProfile } from './readers/cursor-profile'
import { readOpenCodeBinderSessions } from './readers/opencode-binder-sessions'
import { readOpenCodePromptFailure } from './readers/opencode-prompt-failure'
import { readOpenCodeGoStoredCredential } from './readers/opencode-go-credential'
import { readCodexStateThreadInfo } from './readers/codex-state-thread-info'
import { readCodexGoneRunRollout } from './readers/codex-gone-run-rollout'
import { readCodexThreadGoalStatus } from './readers/codex-thread-goal-status'
import { readCodexStateDbBackfillInWorker } from './readers/codex-state-db-backfill'
import { readCodexStateDbIndexedThreads } from '../codex/history/index/codex-state-db'
import { adoptCodexThreadForHome } from './readers/codex-thread-provider-adopt'
import { readHermesSubagents } from './readers/hermes-subagents'
import { errorMessage } from '../../shared/errors/error-message'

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
        return {
          id,
          ok: true,
          value: readOpenCodeGoStoredCredential(request.dbPath)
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
      case 'codexThreadProviderAdopt':
        return {
          id,
          ok: true,
          value: adoptCodexThreadForHome(
            request.codexHomePath,
            request.threadId,
            request.sqliteHomeEnv,
            request.rolloutPath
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
              error: errorMessage(err)
            })
          )
      case 'browserHistory': {
        const result = readHistoryForImport(request)
        const value =
          request.installed?.purpose === 'preview' ? browserHistoryCountResult(result) : result
        return { id, ok: true, value }
      }
      case 'hermesSubagents':
        return {
          id,
          ok: true,
          value: readHermesSubagents(request)
        }
    }
    return unknownKind(id, kind)
  } catch (err) {
    return {
      id,
      ok: false,
      error: errorMessage(err)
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
