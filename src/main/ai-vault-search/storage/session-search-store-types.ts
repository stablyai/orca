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
  failedMtimeMs: number | null
  sessionRowId?: number | null
  cwdMissing?: boolean
  /** Antigravity rows only: its renames never touch the transcript, so passes compare titles. */
  title?: string | null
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

export type DiscoverDeletedSources = (paths: readonly string[]) => Promise<readonly string[]>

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
  | 'close'
  | 'retentionCutoff'
  | 'setRetentionCutoffMs'
> & {
  readonly acceptingReads?: boolean
  updateAntigravitySessions(update: AntigravityColumnUpdate): Promise<boolean>
  purgeOlderThan(
    cutoffMs: number | null,
    signal?: AbortSignal,
    discoverDeleted?: DiscoverDeletedSources
  ): Promise<void>
  prepare?(): Promise<void>
  flush?(): Promise<void>
}
