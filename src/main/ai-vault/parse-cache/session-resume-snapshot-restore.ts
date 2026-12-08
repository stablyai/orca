import { createHash } from 'node:crypto'
import { readTranscriptSlice } from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import {
  throwIfAiVaultScanCancelled,
  waitForAiVaultScan
} from '../scan-lifecycle/ai-vault-scan-cancellation'
import type { SessionFileCandidate } from '../session-scanner-types'
import { TranscriptMessageChannel } from '../transcripts/session-transcript-channel'
import type { SkippedTranscriptRecord } from '../transcripts/session-transcript-record-budget'
import type { SessionParseResumePoint } from './session-parse-cache-store'
import { restoredResumableStateFor } from './session-resume-state-factories'
import type { PersistedResumeSnapshot, TranscriptHead } from './session-resume-snapshot-row'

// Enough to cover Codex's session_meta line, which names the session and its cwd.
const RESUME_HEAD_BYTES = 4096

/** Fingerprint the transcript's first bytes, bounded by the resume offset and a few KB. */
export async function readTranscriptHead(
  path: string,
  byteOffset: number,
  signal?: AbortSignal
): Promise<TranscriptHead | null> {
  const bytes = Math.min(RESUME_HEAD_BYTES, byteOffset)
  try {
    const slice = await waitForAiVaultScan(
      readTranscriptSlice(path, 0, bytes, 'scan', signal),
      signal
    )
    return slice.length === bytes
      ? { bytes, hash: createHash('sha256').update(slice).digest('hex') }
      : null
  } catch (error) {
    throwIfAiVaultScanCancelled(signal)
    // Without a fingerprint the point is not persisted; the next restart pays one full parse.
    if (error instanceof Error && error.name === 'AbortError') {
      throw error
    }
    return null
  }
}

/** Only folds whose parser exposes plain-data state, cut at a fingerprinted line boundary. */
export function persistedResumeSnapshotOf(
  resume: SessionParseResumePoint | null
): PersistedResumeSnapshot | undefined {
  if (!resume?.head || resume.chunkSeries) {
    return undefined
  }
  const state = resume.state.snapshot?.()
  return state === undefined
    ? undefined
    : {
        byteOffset: resume.byteOffset,
        mtimeMs: resume.mtimeMs,
        sizeBytes: resume.sizeBytes ?? null,
        head: resume.head,
        state
      }
}

/**
 * Rebuild the resume point a previous scanner process persisted. The reader still checks growth,
 * mtime and the line boundary; this adds the row version and the head fingerprint.
 */
export async function restorePersistedResumePoint(args: {
  candidate: SessionFileCandidate
  snapshot: PersistedResumeSnapshot | undefined
  row: { mtimeMs: number; sizeBytes: number | null; skippedRecords?: SkippedTranscriptRecord[] }
  signal?: AbortSignal
}): Promise<SessionParseResumePoint | null> {
  const { candidate, snapshot, row, signal } = args
  const size = candidate.file.sizeBytes
  if (
    !snapshot ||
    snapshot.mtimeMs !== row.mtimeMs ||
    snapshot.sizeBytes !== row.sizeBytes ||
    typeof size !== 'number' ||
    size < snapshot.byteOffset
  ) {
    return null
  }
  const channel = new TranscriptMessageChannel()
  const state = restoredResumableStateFor(candidate, channel, snapshot.state)
  if (!state) {
    return null
  }
  const head = await readTranscriptHead(candidate.file.path, snapshot.head.bytes, signal)
  if (head?.hash !== snapshot.head.hash) {
    return null
  }
  return {
    state,
    channel,
    byteOffset: snapshot.byteOffset,
    mtimeMs: snapshot.mtimeMs,
    sizeBytes: snapshot.sizeBytes ?? undefined,
    skippedRecords: row.skippedRecords ?? [],
    // The prefix hash cannot be persisted; consumers then append without a prefix proof.
    prefixHash: null,
    head: snapshot.head
  }
}
