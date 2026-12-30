import {
  throwIfAiVaultScanCancelled,
  waitForAiVaultScan
} from '../scan-lifecycle/ai-vault-scan-cancellation'
import { noteAiVaultScanContentRead } from '../scan-lifecycle/ai-vault-scan-progress'
import { createPrefixHasher } from '../parse-cache/session-resume-points'
import { readTranscriptSlice } from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { WslTranscriptFsError } from '../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
import type { AiVaultSession } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { parseAgentSessionFile } from '../parsing/session-scanner-agent-parser'
import {
  consumeCompleteJsonlLines,
  noteTranscriptSourceFailure
} from '../parsing/session-scanner-jsonl-reader'
import { isZstdTranscriptPath } from '../../native-chat/transcript-streaming/transcript-zstd-decompression'
import { isAntigravityChunkTranscriptPath } from '../scanners/antigravity/session-scanner-antigravity-paths'
import { readResumableAntigravityChunkTranscript } from '../scanners/antigravity/antigravity-chunk-resumable-reader'
import {
  fileVersionStamp,
  type ResumableSessionParseState,
  type SessionFileCandidate
} from '../session-scanner-types'
import {
  invalidateSessionParseCacheEntry,
  type SessionParseResumePoint
} from '../parse-cache/session-parse-cache-store'
import { TranscriptMessageChannel } from './session-transcript-channel'
import { hasTranscriptConsumers, transcriptResumableOffsets } from './session-transcript-consumers'
import {
  mergeSkippedTranscriptRecords,
  type SkippedTranscriptRecord
} from './session-transcript-record-budget'

type TranscriptSessionEnrichment = {
  /** Complete consumer metadata before committing; the returned fold stays unmodified. */
  indexing?: boolean
  sessionForConsumers?: (session: AiVaultSession | null) => Promise<AiVaultSession | null>
}

const NEWLINE_BYTE = 0x0a

export type TranscriptReadStats = {
  incremental: number
  fullParses: number
  // Count excluded transcripts separately from incremental reads; no bytes were consumed.
  earlyStopped: number
  bytesRead: number
}

export type ResumableTranscriptRead = {
  session: AiVaultSession | null
  resume: SessionParseResumePoint | null
}

/** Drop the reader-owned resume point so lagging consumers can receive a full replacement stream. */
export function requestWholeTranscriptRead(path: string): void {
  invalidateSessionParseCacheEntry(path)
}

/** Resume append-only transcripts only while the recorded offset remains on a valid line boundary. */
export async function readResumableTranscript(
  args: TranscriptSessionEnrichment & {
    candidate: SessionFileCandidate
    platform: NodeJS.Platform
    resume: SessionParseResumePoint | null
    stateFactory: (messages: TranscriptMessageChannel) => ResumableSessionParseState
    stats?: TranscriptReadStats
    signal?: AbortSignal
  }
): Promise<ResumableTranscriptRead> {
  const { file } = args.candidate
  if (args.candidate.agent === 'antigravity' && isAntigravityChunkTranscriptPath(file.path)) {
    return readResumableAntigravityChunkTranscript(args)
  }
  const resume = args.resume
  // Codex .jsonl.zst archives never grow; DSH v4 .jsonl.zstd appends standalone Zstandard frames at byte boundaries.
  const archived = isZstdTranscriptPath(file.path)
  const compressedFrameResume = archived && args.candidate.agent === 'dsh'
  const canResume =
    resume !== null &&
    typeof file.sizeBytes === 'number' &&
    file.sizeBytes >= resume.byteOffset &&
    file.mtimeMs >= resume.mtimeMs &&
    // A changed timestamp without growth signals a rewrite, even at a valid boundary.
    (file.mtimeMs === resume.mtimeMs || file.sizeBytes > (resume.sizeBytes ?? resume.byteOffset)) &&
    (archived
      ? compressedFrameResume &&
        resume.byteOffset > 0 &&
        file.sizeBytes > resume.byteOffset &&
        (await startsWithZstdFrameMagicAt(file.path, resume.byteOffset, args.signal))
      : resume.byteOffset === 0 ||
        (await endsWithNewlineAt(file.path, resume.byteOffset, args.signal)))

  // Isolate cached state so failed reads cannot double-count lines on retry.
  const channel = canResume ? resume.channel : new TranscriptMessageChannel()
  const state = canResume ? resume.state.clone() : args.stateFactory(channel)
  const startOffset = canResume ? resume.byteOffset : 0
  const stoppedBeforeRead = state.shouldStop?.() === true
  if (args.stats) {
    if (stoppedBeforeRead) {
      args.stats.earlyStopped++
    } else if (canResume) {
      args.stats.incremental++
    } else {
      args.stats.fullParses++
    }
  }

  // Hash only for consumers: they compare prefixes after a restart drops this resume point.
  const prefixHash = canResume
    ? (resume.prefixHash?.copy() ?? null)
    : !archived && hasTranscriptConsumers()
      ? createPrefixHasher(args.candidate)
      : null
  const prefixOffsets =
    !canResume && prefixHash ? nonEmpty(transcriptResumableOffsets(args.candidate)) : undefined
  channel.beginRead({
    candidate: args.candidate,
    indexing: args.indexing,
    signal: args.signal,
    mode: canResume ? 'append' : 'replace',
    previousByteOffset: startOffset,
    identity: () => state.identity?.() ?? null,
    prefixOffsets
  })
  try {
    // Archives are covered through their compressed size, which search cursors compare to stat size.
    const coveredThrough = archived ? (file.sizeBytes ?? 0) : null
    const bounded = archived
      ? compressedFrameResume && (file.sizeBytes ?? 0) > startOffset
      : args.candidate.limitToStatSize
    const rawEnd = bounded && file.sizeBytes !== undefined ? file.sizeBytes - 1 : undefined
    const readResult = await consumeCompleteJsonlLines({
      path: file.path,
      start: startOffset,
      end: rawEnd,
      prefixHash,
      prefixCheckpoints: prefixOffsets && {
        offsets: prefixOffsets,
        reached: (offset, digest) => channel.prefixReached(offset, digest)
      },
      onLine: (line) => state.consumeLine(line),
      drain: () => channel.drain(),
      onBytesRead: (bytes) => noteAiVaultScanContentRead(args.signal, bytes),
      // Preserve `this` for parsers that implement these hooks as methods.
      onLineBytes: state.consumeLineBytes?.bind(state),
      shouldStop: state.shouldStop?.bind(state),
      allowCompressedFrameResume: compressedFrameResume && canResume,
      signal: args.signal
    })
    if (args.stats) {
      args.stats.bytesRead += readResult.bytesRead
    }

    state.touchFile(file)

    // Show an unterminated tail without caching or publishing it until the line is complete.
    let displayState = state
    if (readResult.trailingPartialLine !== null) {
      const partialLine = readResult.trailingPartialLine
      displayState = state.clone()
      channel.mute(() => displayState.consumeLine(partialLine))
    }

    throwIfAiVaultScanCancelled(args.signal)
    const session = await displayState.finalize(args.platform, { signal: args.signal })
    const consumerSession = args.sessionForConsumers
      ? await waitForAiVaultScan(args.sessionForConsumers(session), args.signal)
      : session
    throwIfAiVaultScanCancelled(args.signal)
    channel.finishRead({
      session: consumerSession,
      byteOffset: coveredThrough ?? readResult.consumedThrough,
      incomplete: false,
      prefixHash: readResult.prefixHash?.copy().digest('hex')
    })
    return {
      session,
      resume: {
        state,
        byteOffset: coveredThrough ?? readResult.consumedThrough,
        mtimeMs: file.mtimeMs,
        sizeBytes: file.sizeBytes,
        channel,
        // Retain earlier skips only for append reads; replacements revisit those records.
        skippedRecords: mergeSkippedTranscriptRecords(
          canResume ? resume.skippedRecords : [],
          readResult.skippedRecords
        ),
        prefixHash: readResult.prefixHash ?? null
      }
    }
  } catch (error) {
    channel.finishRead({
      session: null,
      byteOffset: startOffset,
      incomplete: true,
      cancelled:
        args.signal?.aborted === true || (error instanceof Error && error.name === 'AbortError')
    })
    throwIfAiVaultScanCancelled(args.signal)
    // A torn or rewritten appended zstd frame falls back cleanly to a full read from byte 0;
    // if even a full read hits an unfinished trailing frame after a valid header, keep the committed prefix.
    if (compressedFrameResume && !(error instanceof WslTranscriptFsError)) {
      if (canResume) {
        return readResumableTranscript({
          indexing: args.indexing,
          sessionForConsumers: args.sessionForConsumers,
          candidate: args.candidate,
          platform: args.platform,
          resume: null,
          stateFactory: args.stateFactory,
          stats: args.stats,
          signal: args.signal
        })
      }
      const committed = await state.finalize(args.platform, { signal: args.signal })
      if (committed) {
        // The parse cache records its displayed session through this callback; the channel stays incomplete.
        if (args.sessionForConsumers) {
          await waitForAiVaultScan(args.sessionForConsumers(committed), args.signal)
          throwIfAiVaultScanCancelled(args.signal)
        }
        return {
          session: committed,
          resume: {
            state,
            byteOffset: 0,
            mtimeMs: file.mtimeMs,
            sizeBytes: file.sizeBytes,
            channel,
            skippedRecords: [],
            prefixHash: null
          }
        }
      }
    }
    throw error
  }
}

/** Rewritten document formats always publish a whole-file replacement with no resume cursor. */
export async function readWholeTranscript(
  args: TranscriptSessionEnrichment & {
    candidate: SessionFileCandidate
    platform: NodeJS.Platform
    stats?: TranscriptReadStats
    signal?: AbortSignal
    onSkippedRecords?: (records: SkippedTranscriptRecord[]) => void
  }
): Promise<AiVaultSession | null> {
  const { file } = args.candidate
  if (args.stats) {
    args.stats.fullParses++
    args.stats.bytesRead += file.sizeBytes ?? 0
  }
  noteAiVaultScanContentRead(args.signal, file.sizeBytes ?? 0)
  const channel = new TranscriptMessageChannel()
  channel.beginRead({
    candidate: args.candidate,
    mode: 'replace',
    previousByteOffset: 0,
    indexing: args.indexing,
    signal: args.signal
  })
  try {
    const session = await parseAgentSessionFile(
      args.candidate,
      args.platform,
      channel,
      args.signal,
      args.onSkippedRecords
    )
    const consumerSession = args.sessionForConsumers
      ? await waitForAiVaultScan(args.sessionForConsumers(session), args.signal)
      : session
    throwIfAiVaultScanCancelled(args.signal)
    channel.finishRead({
      session: consumerSession,
      byteOffset: fileVersionStamp(file) ?? 0,
      incomplete: false
    })
    return session
  } catch (error) {
    channel.finishRead({
      session: null,
      byteOffset: 0,
      incomplete: true,
      cancelled:
        args.signal?.aborted === true || (error instanceof Error && error.name === 'AbortError')
    })
    throwIfAiVaultScanCancelled(args.signal)
    throw error
  }
}

function nonEmpty(offsets: ReadonlySet<number>): ReadonlySet<number> | undefined {
  return offsets.size > 0 ? offsets : undefined
}

// Zstandard frame magic (little-endian 0xFD2FB528) marks a standalone concatenated frame boundary.
async function startsWithZstdFrameMagicAt(
  path: string,
  offset: number,
  signal?: AbortSignal
): Promise<boolean> {
  try {
    const slice = await waitForAiVaultScan(
      readTranscriptSlice(path, offset, 4, 'scan', signal),
      signal
    )
    return (
      slice.length === 4 &&
      slice[0] === 0x28 &&
      slice[1] === 0xb5 &&
      slice[2] === 0x2f &&
      slice[3] === 0xfd
    )
  } catch (error) {
    noteTranscriptSourceFailure(error)
    throw error
  }
}

// Heuristic: a growing rewrite can preserve this newline and evade detection until cache invalidation.
async function endsWithNewlineAt(
  path: string,
  offset: number,
  signal?: AbortSignal
): Promise<boolean> {
  try {
    const slice = await waitForAiVaultScan(
      readTranscriptSlice(path, offset - 1, 1, 'scan', signal),
      signal
    )
    return slice.length === 1 && slice[0] === NEWLINE_BYTE
  } catch (error) {
    noteTranscriptSourceFailure(error)
    throw error
  }
}
