import type { WorkerThreadFactory } from '../worker-threads/worker-thread-transport'
import {
  ForeignSqliteReaderLane,
  type ForeignSqliteReaderLaneSettings
} from './foreign-sqlite-reader-lane'
import type { ForeignSqliteReaderKind } from './foreign-sqlite-reader-protocol'
import {
  codexStateDbBackfillReadFailure,
  codexStateDbIndexedThreadsReadFailure,
  parseCodexStateDbBackfillRead,
  parseCodexStateDbIndexedThreadsRead
} from './codex-state-db-backfill-result'
import { browserHistoryReadFailure, parseBrowserHistoryReadResult } from './browser-history-result'
import {
  parseSiteCookieSourceRead,
  siteCookieSourceReadFailure
} from './browser-site-cookie-source-result'
import { cursorProfileReadFailure, parseCursorProfileReadResult } from './cursor-profile-result'
import {
  openCodeBinderSessionsFailure,
  parseOpenCodeBinderSessions
} from './opencode-binder-sessions-result'
import {
  openCodePromptFailureUnavailable,
  parseOpenCodePromptFailureResult
} from './opencode-prompt-failure-result'
import {
  openCodeGoStoredCredentialUnreadable,
  parseOpenCodeGoStoredCredential
} from './opencode-go-credential-result'
import {
  codaTranscriptFullFailure,
  codaTranscriptTailFailure,
  codaTitleUpdateFailure,
  parseCodaTranscriptFullResult,
  parseCodaTranscriptTailResult,
  parseCodaTitleUpdateResult
} from './coda-transcript-result'
import {
  parseCodexStateThreadInfo,
  parseCodexThreadGoalStatus
} from './foreign-sqlite-reader-protocol'
import { DEFAULT_IDLE_TEARDOWN_MS, READ_TIMEOUT_MS } from './foreign-sqlite-reader-lane-settings'
import type { CursorDesktopProfileReadResult } from './cursor-profile-result'
import type { BinderSessionRow } from './opencode-binder-sessions-result'
import type { OpenCodePromptFailureResult } from './opencode-prompt-failure-result'
import type { OpenCodeGoStoredCredentialRead } from './opencode-go-credential-result'
import type {
  CodaTranscriptFullResult,
  CodaTranscriptTailResult,
  CodaTitleUpdateResult
} from './coda-transcript-result'
import type {
  CodexStateThreadInfo,
  CodexThreadGoalStatusRead
} from './foreign-sqlite-reader-protocol'
import type { CodexStateDbBackfillRead } from './codex-state-db-backfill-result'
import type { CodexStateDbIndexedThreadsResult } from '../codex/history/index/codex-state-db'
import type { BrowserHistorySqliteReadResult } from './browser-history-result'
import type { SiteCookieSourceRead } from './browser-site-cookie-source-result'

export type ForeignSqliteReaderLanes = {
  cursorProfile: ForeignSqliteReaderLane<CursorDesktopProfileReadResult>
  openCodeBinderSessions: ForeignSqliteReaderLane<BinderSessionRow[]>
  openCodePromptFailure: ForeignSqliteReaderLane<OpenCodePromptFailureResult>
  openCodeGoCredential: ForeignSqliteReaderLane<OpenCodeGoStoredCredentialRead>
  codaTranscriptFull: ForeignSqliteReaderLane<CodaTranscriptFullResult>
  codaTranscriptTail: ForeignSqliteReaderLane<CodaTranscriptTailResult>
  codaSessionTitleUpdate: ForeignSqliteReaderLane<CodaTitleUpdateResult>
  codexStateThreadInfo: ForeignSqliteReaderLane<CodexStateThreadInfo>
  codexThreadGoalStatus: ForeignSqliteReaderLane<CodexThreadGoalStatusRead>
  codexStateDbBackfillWsl: ForeignSqliteReaderLane<CodexStateDbBackfillRead>
  codexStateDbBackfillHost: ForeignSqliteReaderLane<CodexStateDbBackfillRead>
  codexStateDbIndexedThreadsWsl: ForeignSqliteReaderLane<CodexStateDbIndexedThreadsResult>
  codexStateDbIndexedThreadsHost: ForeignSqliteReaderLane<CodexStateDbIndexedThreadsResult>
  browserHistory: ForeignSqliteReaderLane<BrowserHistorySqliteReadResult>
  browserSiteCookieSource: ForeignSqliteReaderLane<SiteCookieSourceRead>
}

export function buildForeignSqliteReaderLanes(options: {
  workerFactory: WorkerThreadFactory
  log?: (message: string) => void
  timeoutMs?: number
  idleTeardownMs?: Partial<Record<ForeignSqliteReaderKind, number>>
}): ForeignSqliteReaderLanes {
  const settings = (kind: ForeignSqliteReaderKind): ForeignSqliteReaderLaneSettings => ({
    workerFactory: options.workerFactory,
    log: options.log ?? ((message: string) => console.warn(message)),
    timeoutMs: options.timeoutMs ?? READ_TIMEOUT_MS[kind],
    idleTeardownMs: options.idleTeardownMs?.[kind] ?? DEFAULT_IDLE_TEARDOWN_MS[kind]
  })
  const backfillLane = () =>
    new ForeignSqliteReaderLane(
      'codexStateDbBackfill',
      parseCodexStateDbBackfillRead,
      codexStateDbBackfillReadFailure,
      settings('codexStateDbBackfill')
    )
  const indexedThreadsLane = () =>
    new ForeignSqliteReaderLane(
      'codexStateDbIndexedThreads',
      parseCodexStateDbIndexedThreadsRead,
      codexStateDbIndexedThreadsReadFailure,
      settings('codexStateDbIndexedThreads')
    )
  return {
    cursorProfile: new ForeignSqliteReaderLane(
      'cursorProfile',
      parseCursorProfileReadResult,
      cursorProfileReadFailure,
      settings('cursorProfile')
    ),
    openCodeBinderSessions: new ForeignSqliteReaderLane(
      'openCodeBinderSessions',
      parseOpenCodeBinderSessions,
      openCodeBinderSessionsFailure,
      settings('openCodeBinderSessions')
    ),
    openCodePromptFailure: new ForeignSqliteReaderLane(
      'openCodePromptFailure',
      parseOpenCodePromptFailureResult,
      openCodePromptFailureUnavailable,
      { ...settings('openCodePromptFailure'), deadlineIncludesQueue: true }
    ),
    // A failed read must stay distinct from absence: it withholds OPENCODE_API_KEY.
    openCodeGoCredential: new ForeignSqliteReaderLane(
      'openCodeGoCredential',
      parseOpenCodeGoStoredCredential,
      openCodeGoStoredCredentialUnreadable,
      settings('openCodeGoCredential')
    ),
    codaTranscriptFull: new ForeignSqliteReaderLane(
      'codaTranscriptFull',
      parseCodaTranscriptFullResult,
      codaTranscriptFullFailure,
      settings('codaTranscriptFull')
    ),
    codaTranscriptTail: new ForeignSqliteReaderLane(
      'codaTranscriptTail',
      parseCodaTranscriptTailResult,
      codaTranscriptTailFailure,
      settings('codaTranscriptTail')
    ),
    codaSessionTitleUpdate: new ForeignSqliteReaderLane(
      'codaSessionTitleUpdate',
      parseCodaTitleUpdateResult,
      codaTitleUpdateFailure,
      settings('codaSessionTitleUpdate')
    ),
    codexStateThreadInfo: new ForeignSqliteReaderLane(
      'codexStateThreadInfo',
      parseCodexStateThreadInfo,
      () => ({ ok: false, error: 'Could not read Codex state database.' }),
      settings('codexStateThreadInfo')
    ),
    codexThreadGoalStatus: new ForeignSqliteReaderLane(
      'codexThreadGoalStatus',
      parseCodexThreadGoalStatus,
      () => ({ status: null }),
      { ...settings('codexThreadGoalStatus'), deadlineIncludesQueue: true }
    ),
    codexStateDbBackfillWsl: backfillLane(),
    codexStateDbBackfillHost: backfillLane(),
    codexStateDbIndexedThreadsWsl: indexedThreadsLane(),
    codexStateDbIndexedThreadsHost: indexedThreadsLane(),
    browserHistory: new ForeignSqliteReaderLane(
      'browserHistory',
      parseBrowserHistoryReadResult,
      browserHistoryReadFailure,
      settings('browserHistory')
    ),
    browserSiteCookieSource: new ForeignSqliteReaderLane(
      'browserSiteCookieSource',
      parseSiteCookieSourceRead,
      siteCookieSourceReadFailure,
      settings('browserSiteCookieSource')
    )
  }
}
