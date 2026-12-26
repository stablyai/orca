import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import type { NativeChatTurnEvidence } from '../../../../native-chat/transcript-decoding/transcript-turn-evidence'

export type LocalTranscriptReadSuccess = {
  ok: true
  filePath: string
  sourceFingerprint: string
  boundaryCheckpoint: string
  messages: NativeChatMessage[]
  nextOffset: number
  limited: boolean
  clipping: string[]
  warnings: string[]
  /** An initial page's newest turn marker, from the bytes it decoded. */
  turn?: NativeChatTurnEvidence
  /** A tail page's backward boundary: where the next older page ends, or null at the file start. */
  older?: TranscriptOlderBoundary | null
}

/** Where a backward page ends: normally the start of the oldest message the newer page kept;
 *  `insideRecord` when the newer window held no line start, so the offset is inside a record
 *  too long to read, whose start is further back. Plus the hash of the bytes before it. */
export type WorkerTranscriptOlderBoundary = {
  offset: number
  insideRecord?: true
  /** Where that record's text ends (its line end), once a scan read it; an unfinished record
   *  has none. */
  recordEnd?: number
  boundaryCheckpoint: string
  /** The file's size and mtime when the boundary was issued: an append-only file never shrinks or
   *  changes in place. */
  sourceSize: number
  sourceMtimeMs: number
}

/** A record start in a compressed transcript's decompressed text; an archive is rewritten, never
 *  appended to, so only its version matters. */
export type CompressedTranscriptOlderBoundary = {
  compressed: true
  offset: number
  /** Digest of the archive's version stamp. */
  version: string
}

export type TranscriptOlderBoundary =
  | WorkerTranscriptOlderBoundary
  | CompressedTranscriptOlderBoundary

export type LocalTranscriptPage = Omit<LocalTranscriptReadSuccess, 'boundaryCheckpoint'>

export type LocalTranscriptReadResult =
  | { ok: false; reason: 'source_changed' | 'transcript_unreadable'; warnings: string[] }
  | LocalTranscriptReadSuccess
