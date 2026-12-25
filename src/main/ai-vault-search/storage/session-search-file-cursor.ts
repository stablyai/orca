import type { FileWithMtime } from '../../ai-vault/session-scanner-types'

// Index and parse-cache cursors can diverge when either declines a read; track them independently.

export type SessionSearchFileIdentity = { dev: number; ino: number } | null

/** No resume offset exists for a mid-read chunk; force a whole read after interruption. */
export const PARTIAL_FILE_CURSOR = -1

/** A null byteOffset marks a committed prefix that needs a whole read before it can resume. */
export type SessionSearchIndexedFile = {
  byteOffset: number | null
  mtimeMs: number
  sizeBytes: number | null
  snapshotHash?: string
  heldOutAt?: number
}

export const SESSION_SEARCH_FAILURES_BEFORE_HELD_OUT = 3

type FailureRecord = { state: string; failCount: number; failedMtimeMs: number | null }

export function heldOutAt(row: FailureRecord): number | null {
  return row.state === 'failed' && row.failCount >= SESSION_SEARCH_FAILURES_BEFORE_HELD_OUT
    ? row.failedMtimeMs
    : null
}

export function snapshotFields(
  row: FailureRecord & {
    sessionRowId?: number | null
    prefixHash: string | null
  }
) {
  const failed = heldOutAt(row)
  if (failed !== null) {
    return { heldOutAt: failed }
  }
  return row.state === 'current' && typeof row.sessionRowId === 'number' && row.prefixHash
    ? { snapshotHash: row.prefixHash }
    : {}
}

/** Partial writes require whole reads even when mtime and size still match. */
export function requiresWholeRead(indexed: SessionSearchIndexedFile | null): boolean {
  return indexed !== null && indexed.byteOffset === null
}

export function fileIdentity(file: FileWithMtime): SessionSearchFileIdentity {
  return typeof file.dev === 'number' && typeof file.ino === 'number'
    ? { dev: file.dev, ino: file.ino }
    : null
}
