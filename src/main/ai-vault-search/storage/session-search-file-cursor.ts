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
}

/** Partial writes require whole reads even when mtime and size still match. */
export function requiresWholeRead(indexed: SessionSearchIndexedFile | null): boolean {
  return indexed !== null && indexed.byteOffset === null
}

/** What a held-out failure waits to see change: the content revision if the source has one, else its mtime. */
export function failedReadStamp(file: Pick<FileWithMtime, 'mtimeMs' | 'revision'>): number {
  return file.revision ?? file.mtimeMs
}

export function fileIdentity(file: FileWithMtime): SessionSearchFileIdentity {
  return typeof file.dev === 'number' && typeof file.ino === 'number'
    ? { dev: file.dev, ino: file.ino }
    : null
}
