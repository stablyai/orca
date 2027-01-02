import { fileVersionStamp, type SessionFileCandidate } from '../../ai-vault/session-scanner-types'
import type { SessionParseReadRequirement } from '../../ai-vault/parse-cache/session-scanner-parse-cache'
import { resumableStateFactoryFor } from '../../ai-vault/parse-cache/session-resume-state-factories'
import {
  failedReadStamp,
  requiresWholeRead,
  type SessionSearchFileIdentity,
  type SessionSearchIndexedFile
} from '../storage/session-search-file-cursor'
import type {
  SessionSearchFileRow,
  SessionSearchIndexStore
} from '../storage/session-search-store-types'

// Allow transient rewrite failures before holding out a file at an unchanged mtime.
export const SESSION_SEARCH_FAILURES_BEFORE_HELD_OUT = 3

/** any forces a read; whole also discards the session-list resume point to recover missing spans. */
export type SessionSearchReadDecision = 'skip' | SessionParseReadRequirement

type SessionSearchReadDecisionArgs = {
  candidate: SessionFileCandidate
  row: SessionSearchFileRow | undefined
  /** Identity-checked cursor; null means missing or replaced, while a null offset marks a partial read. */
  cursor: SessionSearchIndexedFile | null
  /** Oldest transcript mtime to index; null means all history. */
  cutoffMs: number | null
}

export function sessionSearchReadDecision(
  args: SessionSearchReadDecisionArgs
): SessionSearchReadDecision {
  const { candidate, row, cursor, cutoffMs } = args
  const file = candidate.file
  // Purging removes expired rows; avoid reading files that would immediately expire again.
  if (cutoffMs !== null && file.mtimeMs < cutoffMs) {
    return 'skip'
  }
  if (!row) {
    // A parse resume point can outlive the search row, and the index declines an append it holds no cursor for.
    return resumableStateFactoryFor(candidate) ? 'whole' : 'any'
  }
  if (heldOut(row, failedReadStamp(file))) {
    return 'skip'
  }
  if (row.state === 'due') {
    // Appending cannot recover a span the index missed.
    return 'whole'
  }
  if (cursor === null || requiresWholeRead(cursor)) {
    // Replaced files and incomplete prefixes cannot safely continue an append.
    return 'whole'
  }
  const size = fileVersionStamp(file)
  if (typeof size === 'number' && cursor.byteOffset !== null && cursor.byteOffset > size) {
    return 'whole'
  }
  if (row.state === 'failed') {
    return 'any'
  }
  // An unreadable sidecar or content revision cannot show what the last read indexed.
  if (file.sidecar === 'unknown') {
    return 'any'
  }
  return statMatches(row, file) ? 'skip' : 'any'
}

/** Compute the identity-checked cursor from a loaded row, falling back to SQLite only when omitted. */
export function resolveSessionSearchIndexedFile(
  store: Pick<SessionSearchIndexStore, 'indexedFile' | 'acceptingReads'>,
  row: SessionSearchFileRow | undefined,
  path: string,
  identity: SessionSearchFileIdentity
): SessionSearchIndexedFile | null {
  if (!row || store.acceptingReads === false) {
    return null
  }
  if (row.byteOffset === undefined) {
    return store.indexedFile(path, identity)
  }
  if (
    identity &&
    row.identity &&
    (row.identity.dev !== identity.dev || row.identity.ino !== identity.ino)
  ) {
    return null
  }
  return {
    byteOffset: row.byteOffset,
    mtimeMs: row.mtimeMs,
    sizeBytes: row.sizeBytes
  }
}

/** A skipped alias with a current row is the copy the index keeps, so outranked aliases are never read. */
export function isCurrentSessionSearchAlias(args: SessionSearchReadDecisionArgs): boolean {
  const { candidate, row, cursor, cutoffMs } = args
  return (
    (cutoffMs === null || candidate.file.mtimeMs >= cutoffMs) &&
    row?.state === 'current' &&
    cursor !== null
  )
}

/** A held-out file is retried only when its failed-read stamp changes. */
function heldOut(row: SessionSearchFileRow, stamp: number): boolean {
  return (
    row.state === 'failed' &&
    row.failCount >= SESSION_SEARCH_FAILURES_BEFORE_HELD_OUT &&
    row.failedMtimeMs === stamp
  )
}

function statMatches(row: SessionSearchFileRow, file: SessionFileCandidate['file']): boolean {
  const stamp = fileVersionStamp(file)
  return (
    row.mtimeMs === file.mtimeMs &&
    (row.sizeBytes === null || stamp === undefined || row.sizeBytes === stamp)
  )
}
