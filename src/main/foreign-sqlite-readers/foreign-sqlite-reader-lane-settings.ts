import type { ForeignSqliteReaderKind } from './foreign-sqlite-reader-protocol'

// Foreign SQLite opens can block on WAL rebuilds; isolate each reader so slow databases cannot stall main or peers.

export const READ_TIMEOUT_MS: Record<ForeignSqliteReaderKind, number> = {
  // Allow margin beyond observed 4–6s WAL-index rebuilds.
  cursorProfile: 10_000,
  openCodeBinderSessions: 60_000,
  openCodePromptFailure: 2_000,
  // Same WAL-rebuild margin as Cursor; the usage poll waits on this read.
  openCodeGoCredential: 10_000,
  // Transcript reads can return thousands of rows; the chat view waits on them.
  codaTranscriptFull: 15_000,
  codaTranscriptTail: 10_000,
  // A one-row UPDATE; same WAL-rebuild margin as Cursor.
  codaSessionTitleUpdate: 10_000,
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
export const DEFAULT_IDLE_TEARDOWN_MS: Record<ForeignSqliteReaderKind, number> = {
  cursorProfile: 30_000,
  // Unchanged binder polls skip the worker via file stats, so 30s covers active bursts.
  openCodeBinderSessions: 30_000,
  openCodePromptFailure: 30_000,
  openCodeGoCredential: 30_000,
  // Chat scrolling fires tail reads in bursts; 30s covers an active session.
  codaTranscriptFull: 30_000,
  codaTranscriptTail: 30_000,
  codaSessionTitleUpdate: 30_000,
  codexStateThreadInfo: 30_000,
  codexThreadGoalStatus: 30_000,
  codexStateDbBackfill: 30_000,
  codexStateDbIndexedThreads: 30_000,
  browserHistory: 30_000,
  browserSiteCookieSource: 30_000
}
