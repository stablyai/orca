import {
  throwIfAiVaultScanCancelled,
  waitForAiVaultScan
} from '../scan-lifecycle/ai-vault-scan-cancellation'
import { noteAiVaultScanContentRead } from '../scan-lifecycle/ai-vault-scan-progress'
import { readTranscriptSlice } from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { WslTranscriptFsError } from '../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
import type { AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import { parseAgentSessionFile } from '../parsing/session-scanner-agent-parser'
import {
  consumeCompleteJsonlLines,
  noteTranscriptSourceFailure
} from '../parsing/session-scanner-jsonl-reader'
import { isZstdTranscriptPath } from '../../native-chat/transcript-streaming/transcript-zstd-decompression'
import { isAntigravityChunkTranscriptPath } from '../scanners/antigravity/session-scanner-antigravity-paths'
import { readResumableAntigravityChunkTranscript } from '../scanners/antigravity/antigravity-chunk-resumable-reader'
import { fileVersionStamp } from '../session-scanner-types'
import {
  invalidateSessionParseCacheEntry,
  type SessionParseResumePoint
} from '../parse-cache/session-parse-cache-store'
import {
  mergeSkippedTranscriptRecords,
  type SkippedTranscriptRecord
} from './session-transcript-record-budget'
import {
  beginResumableRead,
  closeFailedRead,
  publishReplacementRead,
  publishResumableRead,
  type OpenTranscriptRead,
  type ResumableTranscriptRead,
  type ResumableTranscriptReadArgs,
  type TranscriptReadArgs
} from './transcript-read-publication'

const NEWLINE_BYTE = 0x0a

export type TranscriptReadStats = {
  incremental: number
  fullParses: number
  // Count excluded transcripts separately from incremental reads; no bytes were consumed.
  earlyStopped: number
  bytesRead: number
}

/** Drop the reader-owned resume point so lagging consumers can receive a full replacement stream. */
export function requestWholeTranscriptRead(path: string): void {
  invalidateSessionParseCacheEntry(path)
}

/** Resume append-only transcripts only while the recorded offset remains on a valid line boundary. */
export async function readResumableTranscript(
  args: ResumableTranscriptReadArgs
): Promise<ResumableTranscriptRead> {
  const { file, agent } = args.candidate
  if (agent === 'antigravity' && isAntigravityChunkTranscriptPath(file.path)) {
    return readResumableAntigravityChunkTranscript(args)
  }
  // Codex .jsonl.zst archives never grow; DSH v4 .jsonl.zstd appends standalone Zstandard frames at byte boundaries.
  const format = !isZstdTranscriptPath(file.path)
    ? 'lines'
    : agent === 'dsh'
      ? 'appended-frames'
      : 'sealed-archive'
  const resume = await usableResumePoint(args, format)
  const read = beginResumableRead(args, resume, format === 'lines')
  try {
    const consumed = await consumeTranscriptFile(args, read, format, resume !== null)
    // Archives are covered through their compressed size, which search cursors compare to stat size.
    const byteOffset = format === 'lines' ? consumed.consumedThrough : (file.sizeBytes ?? 0)
    const prefixHash = consumed.prefixHash ?? null
    const session = await publishResumableRead(args, read, {
      byteOffset,
      trailingPartialLine: consumed.trailingPartialLine,
      prefixHash
    })
    return {
      session,
      resume: {
        state: read.state,
        byteOffset,
        mtimeMs: file.mtimeMs,
        sizeBytes: file.sizeBytes,
        channel: read.channel,
        // Retain earlier skips only for append reads; replacements revisit those records.
        skippedRecords: mergeSkippedTranscriptRecords(
          resume ? resume.skippedRecords : [],
          consumed.skippedRecords
        ),
        prefixHash
      }
    }
  } catch (error) {
    closeFailedRead(read.channel, read.startOffset, error, args.signal)
    if (format !== 'appended-frames' || error instanceof WslTranscriptFsError) {
      throw error
    }
    // A torn or rewritten appended zstd frame falls back cleanly to a full read from byte 0;
    // if even a full read hits an unfinished trailing frame after a valid header, keep the committed prefix.
    const recovered = resume
      ? await readResumableTranscript({ ...args, resume: null })
      : await keepCommittedFrames(args, read)
    if (!recovered) {
      throw error
    }
    return recovered
  }
}

/** How a transcript file grows: by lines, by whole compressed frames, or not at all. */
type TranscriptFormat = 'lines' | 'appended-frames' | 'sealed-archive'

async function usableResumePoint(
  { candidate: { file }, resume, signal }: ResumableTranscriptReadArgs,
  format: TranscriptFormat
): Promise<SessionParseResumePoint | null> {
  const { sizeBytes } = file
  const grown =
    resume !== null &&
    typeof sizeBytes === 'number' &&
    sizeBytes >= resume.byteOffset &&
    file.mtimeMs >= resume.mtimeMs &&
    // A changed timestamp without growth signals a rewrite, even at a valid boundary.
    (file.mtimeMs === resume.mtimeMs || sizeBytes > (resume.sizeBytes ?? resume.byteOffset))
  if (!grown) {
    return null
  }
  const { byteOffset } = resume
  const atBoundary =
    format === 'lines'
      ? byteOffset === 0 || (await endsWithNewlineAt(file.path, byteOffset, signal))
      : format === 'appended-frames' &&
        byteOffset > 0 &&
        sizeBytes > byteOffset &&
        (await startsWithZstdFrameMagicAt(file.path, byteOffset, signal))
  return atBoundary ? resume : null
}

async function consumeTranscriptFile(
  { candidate: { file, limitToStatSize }, stats, signal }: ResumableTranscriptReadArgs,
  { channel, state, startOffset, prefixHash, prefixOffsets }: OpenTranscriptRead,
  format: TranscriptFormat,
  resumed: boolean
): Promise<Awaited<ReturnType<typeof consumeCompleteJsonlLines>>> {
  const bounded =
    format === 'lines'
      ? limitToStatSize
      : format === 'appended-frames' && (file.sizeBytes ?? 0) > startOffset
  const consumed = await consumeCompleteJsonlLines({
    path: file.path,
    start: startOffset,
    end: bounded && file.sizeBytes !== undefined ? file.sizeBytes - 1 : undefined,
    prefixHash,
    prefixCheckpoints: prefixOffsets && {
      offsets: prefixOffsets,
      reached: (offset, digest) => channel.prefixReached(offset, digest)
    },
    onLine: (line) => state.consumeLine(line),
    drain: () => channel.drain(),
    onBytesRead: (bytes) => noteAiVaultScanContentRead(signal, bytes),
    // Preserve `this` for parsers that implement these hooks as methods.
    onLineBytes: state.consumeLineBytes?.bind(state),
    shouldStop: state.shouldStop?.bind(state),
    allowCompressedFrameResume: format === 'appended-frames' && resumed,
    signal
  })
  if (stats) {
    stats.bytesRead += consumed.bytesRead
  }
  return consumed
}

/** The session of the frames that were whole before the read failed, if they make one. */
async function keepCommittedFrames(
  args: ResumableTranscriptReadArgs,
  { channel, state }: OpenTranscriptRead
): Promise<ResumableTranscriptRead | null> {
  const { file } = args.candidate
  const session = await state.finalize(args.platform, { signal: args.signal })
  if (!session) {
    return null
  }
  // The parse cache records its displayed session through this callback; the channel stays incomplete.
  if (args.sessionForConsumers) {
    await waitForAiVaultScan(args.sessionForConsumers(session), args.signal)
    throwIfAiVaultScanCancelled(args.signal)
  }
  return {
    session,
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

/** Rewritten document formats always publish a whole-file replacement with no resume cursor. */
export async function readWholeTranscript(
  args: TranscriptReadArgs & {
    onSkippedRecords?: (records: SkippedTranscriptRecord[]) => void
  }
): Promise<AiVaultSession | null> {
  const { file } = args.candidate
  if (args.stats) {
    args.stats.fullParses++
    args.stats.bytesRead += file.sizeBytes ?? 0
  }
  noteAiVaultScanContentRead(args.signal, file.sizeBytes ?? 0)
  return publishReplacementRead(args, async (channel) => ({
    session: await parseAgentSessionFile(
      args.candidate,
      args.platform,
      channel,
      args.signal,
      args.onSkippedRecords
    ),
    byteOffset: fileVersionStamp(file) ?? 0
  }))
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
