import { fileVersionStamp, type SessionFileCandidate } from '../../ai-vault/session-scanner-types'
import type { SessionParseReadRequirement } from '../../ai-vault/parse-cache/session-scanner-parse-cache'
import { resumableStateFactoryFor } from '../../ai-vault/parse-cache/session-resume-state-factories'
import {
  requiresWholeRead,
  type SessionSearchIndexedFile
} from '../storage/session-search-file-cursor'
import type { SessionSearchFileRow } from '../storage/session-search-store-types'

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
  retryWire?: boolean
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
  if (file.contentRevision !== undefined && file.contentRevision !== row.contentRevision) {
    return 'any'
  }
  const failed = row.state === 'failed'
  // If a refused wire then disappears, its metadata alone cannot replace committed turns.
  if (
    failed &&
    row.contentRevision !== undefined &&
    file.contentRevision === undefined &&
    row.sessionRowId != null &&
    statMatches(row, file)
  ) {
    return 'skip'
  }
  // Restoring read access can leave both the manifest and the wire stat unchanged.
  const retryWire =
    args.retryWire && candidate.agent === 'kimi' && file.contentRevision !== undefined
  if (
    failed &&
    !retryWire &&
    row.failCount >= SESSION_SEARCH_FAILURES_BEFORE_HELD_OUT &&
    row.failedMtimeMs === file.mtimeMs
  ) {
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
  return !failed && statMatches(row, file) ? 'skip' : 'any'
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

function statMatches(row: SessionSearchFileRow, file: SessionFileCandidate['file']): boolean {
  const stamp = fileVersionStamp(file)
  return (
    row.mtimeMs === file.mtimeMs &&
    (row.sizeBytes === null || stamp === undefined || row.sizeBytes === stamp)
  )
}
