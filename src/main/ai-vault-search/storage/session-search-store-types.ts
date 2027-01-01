import type { TranscriptResumableCursor } from '../../ai-vault/transcripts/session-transcript-consumers'
import type { SessionSearchStore } from './session-search-store'
import type { SessionSearchFileIdentity } from './session-search-file-cursor'

/** Due files need a full reread; failed reads track counts and mtime to bound retries. */
export type SessionSearchFileState = 'current' | 'due' | 'failed'

export type SessionSearchFileRow = {
  path: string
  identity: SessionSearchFileIdentity
  mtimeMs: number
  sizeBytes: number | null
  state: SessionSearchFileState
  failCount: number
  /** The `failedReadStamp` of the last failed read; an mtime in rows written before revisions were stamped. */
  failedMtimeMs: number | null
  /** Committed byte offset (null for partial cursors); avoids N+1 indexedFile queries when populated. */
  byteOffset?: number | null
  sessionRowId?: number | null
  cwdMissing?: boolean
  /** Antigravity rows only: its renames never touch the transcript, so passes compare titles. */
  title?: string | null
}

export type SessionSearchRecentRetirementArgs = {
  limit: number
  roots: readonly string[]
  exclude: (path: string) => boolean
  signal?: AbortSignal
}

export type AntigravityColumnUpdate = {
  column: 'cwd' | 'title'
  values: readonly (readonly [path: string, value: string])[]
}

export type SessionSearchResumableCursor = TranscriptResumableCursor

export type SessionSearchStateCounts = {
  current: number
  due: number
  failed: number
  /** Session counts distinguish indexed content from files that have only been discovered. */
  sessionsByAgent: Record<string, number>
  messages: number
}

export type SessionSearchIndexStore = Pick<
  SessionSearchStore,
  | 'indexedFile'
  | 'coversTranscript'
  | 'resumableCursor'
  | 'beginWrite'
  | 'writeCommitted'
  | 'reportWriteFailure'
  | 'files'
  | 'setFileState'
  | 'stateCounts'
  | 'removeFile'
  | 'purgeOlderThan'
  | 'close'
  | 'retentionCutoff'
  | 'setRetentionCutoffMs'
> & {
  readonly acceptingReads?: boolean
  updateAntigravitySessions(update: AntigravityColumnUpdate): Promise<boolean>
  prepare?(): Promise<void>
  flush?(): Promise<void>
  /** Read metadata rows for a bounded set of paths without scanning the full files table. */
  filesByPaths?(paths: readonly string[]): SessionSearchFileRow[]
  /** Read every file row in event-loop-yielding pages so full sweeps never starve concurrent IPC. */
  filesPaged?(signal?: AbortSignal): Promise<SessionSearchFileRow[]>
  /** Read newest undiscovered paths under `roots` using `files_mtime` without joining `sessions`. */
  recentRetirementPaths?(args: SessionSearchRecentRetirementArgs): Promise<string[]>
}
