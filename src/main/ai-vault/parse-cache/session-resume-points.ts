import { createHash } from 'node:crypto'
import { readTranscriptSlice } from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { isZstdTranscriptPath } from '../../native-chat/transcript-streaming/transcript-zstd-decompression'
import { isOrcaJournalSessionPath } from '#shared/ai-vault/session-display/orca-journal-session-path'
import { waitForAiVaultScan } from '../scan-lifecycle/ai-vault-scan-cancellation'
import { restoreClaudeSessionResumeState } from '../scanners/claude/session-scanner-primary-parsers'
import { restoreCodexSessionResumeState } from '../scanners/codex/session-scanner-codex-resume-restore'
import type { SessionFileCandidate } from '../session-scanner-types'
import { TranscriptMessageChannel } from '../transcripts/session-transcript-channel'
import { hasTranscriptConsumers } from '../transcripts/session-transcript-consumers'
import { ResumableSha256, type PrefixHasher } from '../transcripts/transcript-prefix-hasher'
import { withSessionParseCacheDatabase } from './session-parse-cache-persistence'
import type { SessionParseCacheEntry, SessionParseResumePoint } from './session-parse-cache-store'
import { readResumePointRow, writeResumePointRow } from './session-resume-points-table'
import type { TranscriptWindow } from './session-resume-snapshot-row'

// Below this a full re-read is cheap; above it a restarted scanner would re-read it all.
const DEFAULT_RESUME_POINT_MIN_BYTES = 8 * 1024 * 1024
const WINDOW_BYTES = 4096
let resumePointMinBytes = DEFAULT_RESUME_POINT_MIN_BYTES

export function setResumePointMinBytesForTests(bytes?: number): void {
  resumePointMinBytes = bytes ?? DEFAULT_RESUME_POINT_MIN_BYTES
}

/** Only large Codex and Claude transcripts persist a fold; other formats keep in-memory resumes. */
export function isResumePointCandidate(candidate: SessionFileCandidate): boolean {
  const { path, sizeBytes } = candidate.file
  return (
    (candidate.agent === 'codex' || candidate.agent === 'claude') &&
    !isOrcaJournalSessionPath(path) &&
    !isZstdTranscriptPath(path) &&
    typeof sizeBytes === 'number' &&
    sizeBytes >= resumePointMinBytes
  )
}

/** Candidates hash with an exportable SHA-256 so search cursors stay provable after a restart. */
export function createPrefixHasher(candidate: SessionFileCandidate): PrefixHasher {
  return isResumePointCandidate(candidate) ? new ResumableSha256() : createHash('sha256')
}

/** Loads the persisted fold only when no in-memory resume exists; any mismatch means a full read. */
export async function restoreResumePoint(
  candidate: SessionFileCandidate,
  key: string,
  row: SessionParseCacheEntry | undefined,
  signal?: AbortSignal
): Promise<SessionParseResumePoint | null> {
  // A repair can drop the parent row before orphan cleanup. A queued row is already current.
  if (!row || !isResumePointCandidate(candidate)) {
    return null
  }
  const { file } = candidate
  const snapshot = withSessionParseCacheDatabase((db) => readResumePointRow(db, key), undefined)
  if (
    !snapshot ||
    (file.sizeBytes ?? 0) < snapshot.byteOffset ||
    file.mtimeMs < snapshot.mtimeMs ||
    // Consumers prove later restarts against this digest; a resume without it would orphan their cursor.
    (snapshot.prefixHash === null && hasTranscriptConsumers())
  ) {
    return null
  }
  const prefixHash =
    snapshot.prefixHash === null ? null : ResumableSha256.fromState(snapshot.prefixHash)
  if (snapshot.prefixHash !== null && !prefixHash) {
    return null
  }
  try {
    const [head, tail] = await readWindows(file.path, snapshot.byteOffset, signal)
    if (!sameWindow(head, snapshot.head) || !sameWindow(tail, snapshot.tail)) {
      return null
    }
  } catch {
    // An unreadable source fails the full read the same way; restore never decides that outcome.
    return null
  }
  const channel = new TranscriptMessageChannel()
  const state =
    candidate.agent === 'claude'
      ? restoreClaudeSessionResumeState(file, channel, snapshot.state)
      : restoreCodexSessionResumeState(file, candidate.codexHome, channel, snapshot.state)
  return state
    ? {
        state,
        byteOffset: snapshot.byteOffset,
        mtimeMs: snapshot.mtimeMs,
        sizeBytes: snapshot.sizeBytes ?? undefined,
        channel,
        // The row saved with this fold carries its budget skips; a row from another version does not.
        skippedRecords:
          row.mtimeMs === snapshot.mtimeMs && row.sizeBytes === snapshot.sizeBytes
            ? (row.skippedRecords ?? [])
            : [],
        prefixHash
      }
    : null
}

/** Best effort after the row is stored, so a cancel here never discards the parse itself. */
export async function persistResumePoint(
  candidate: SessionFileCandidate,
  key: string,
  resume: SessionParseResumePoint | null,
  signal?: AbortSignal
): Promise<void> {
  if (!resume || !isResumePointCandidate(candidate)) {
    return
  }
  // Snapshot first: excluded worker transcripts return nothing and cost no reads.
  const state = resume.state.snapshot?.()
  const prefixHash = resume.prefixHash
  if (state === undefined || (prefixHash !== null && !(prefixHash instanceof ResumableSha256))) {
    return
  }
  const { byteOffset, mtimeMs, sizeBytes } = resume
  try {
    const [head, tail] = await readWindows(candidate.file.path, byteOffset, signal)
    const snapshot = {
      byteOffset,
      mtimeMs,
      sizeBytes: sizeBytes ?? null,
      head,
      tail,
      prefixHash: prefixHash?.exportState() ?? null,
      state
    }
    withSessionParseCacheDatabase((db) => writeResumePointRow(db, key, snapshot), undefined)
  } catch {
    // Cancelled or unreadable: the next restart pays one full read, as before this cache existed.
  }
}

// The first bytes catch a replaced transcript; the bytes before the offset catch an edited fold tail.
async function readWindows(
  path: string,
  byteOffset: number,
  signal?: AbortSignal
): Promise<[TranscriptWindow, TranscriptWindow]> {
  const headBytes = Math.min(WINDOW_BYTES, byteOffset)
  const tailStart = Math.max(0, byteOffset - WINDOW_BYTES)
  const [head, tail] = await Promise.all([
    waitForAiVaultScan(readTranscriptSlice(path, 0, headBytes, 'scan', signal), signal),
    waitForAiVaultScan(
      readTranscriptSlice(path, tailStart, byteOffset - tailStart, 'scan', signal),
      signal
    )
  ])
  return [windowOf(head), windowOf(tail)]
}

function windowOf(bytes: Buffer): TranscriptWindow {
  return { bytes: bytes.length, hash: createHash('sha256').update(bytes).digest('hex') }
}

function sameWindow(actual: TranscriptWindow, expected: TranscriptWindow): boolean {
  return actual.bytes === expected.bytes && actual.hash === expected.hash
}
