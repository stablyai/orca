import type { FileWithMtime } from '../../ai-vault/session-scanner-types'

// Index and parse-cache cursors can diverge when either declines a read; track them independently.

export type SessionSearchFileIdentity = { dev: number; ino: number } | null

/** No resume offset exists for a mid-read chunk; force a whole read after interruption. */
export const PARTIAL_FILE_CURSOR = -1

// Keep repair intent out of the pre-CJK cursor: an older app cannot publish a
// replacement atomically. Only repair-aware writers should see a partial file.
export const SEARCH_FILE_OFFSET = `CASE WHEN EXISTS(
  SELECT 1 FROM cjk_rebuild_sessions r WHERE r.id = f.session_row_id
) THEN ${PARTIAL_FILE_CURSOR} ELSE f.byte_offset END`

/** A null byteOffset marks a committed prefix that needs a whole read before it can resume. */
export type SessionSearchIndexedFile = {
  byteOffset: number | null
  mtimeMs: number
  sizeBytes: number | null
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

export type SessionSearchFileCursor = {
  session_row_id: number | null
  byte_offset: number
  repair?: number
}

// A legacy writer can advance the physical offset while the repair ticket is still present.
export function matchesFileCursor(
  row: SessionSearchFileCursor | undefined,
  expected: SessionSearchFileCursor | undefined
): boolean {
  return (
    row?.session_row_id === expected?.session_row_id &&
    row?.byte_offset === expected?.byte_offset &&
    Boolean(row?.repair) === Boolean(expected?.repair)
  )
}
