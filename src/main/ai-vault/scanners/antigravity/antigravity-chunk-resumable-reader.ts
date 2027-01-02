import type { Stats } from 'node:fs'
import { basename } from 'node:path'
import type { ChunkSeriesResumeFile } from '../../parse-cache/session-parse-cache-store'
import { consumeCompleteJsonlLines } from '../../parsing/session-scanner-jsonl-reader'
import { throwIfAiVaultScanCancelled } from '../../scan-lifecycle/ai-vault-scan-cancellation'
import { noteAiVaultScanContentRead } from '../../scan-lifecycle/ai-vault-scan-progress'
import { TranscriptMessageChannel } from '../../transcripts/session-transcript-channel'
import {
  mergeSkippedTranscriptRecords,
  type SkippedTranscriptRecord
} from '../../transcripts/session-transcript-record-budget'
import {
  beginResumableRead,
  closeFailedRead,
  completeForConsumers,
  isCancelledRead,
  publishReplacementRead,
  publishResumableRead,
  type OpenTranscriptRead,
  type ResumableTranscriptRead,
  type ResumableTranscriptReadArgs
} from '../../transcripts/transcript-read-publication'
import type { PrefixHasher } from '../../transcripts/transcript-prefix-hasher'
import { listAntigravityChunkPaths } from './antigravity-chunk-fs'
import {
  localChunkPrefixOffsets,
  lstatChunkOrFail,
  validateChunkSeriesResume
} from './antigravity-chunk-resume-validation'

type VerifiedTail = Awaited<ReturnType<typeof validateChunkSeriesResume>>

/** Resume multi-file Antigravity chunk series across appends and chunk rotations. */
export async function readResumableAntigravityChunkTranscript(
  args: ResumableTranscriptReadArgs
): Promise<ResumableTranscriptRead> {
  const { file } = args.candidate
  const { chunkPaths, verifiedTail } = await findChunks(args)
  if (chunkPaths === null) {
    await publishReplacementRead(args, async () => ({ session: null, byteOffset: 0 }))
    return { session: null, resume: null }
  }
  const resume = verifiedTail ? args.resume : null
  const read = beginResumableRead(args, resume, true)
  try {
    const series = await readChunks(args, read, chunkPaths, verifiedTail)
    if (args.stats) {
      args.stats.bytesRead += series.bytesRead
    }
    if (series.foundNonFile) {
      await completeForConsumers(args, null, (completed) =>
        read.channel.finishRead({ session: completed, byteOffset: 0, incomplete: false })
      )
      return { session: null, resume: null }
    }
    noteAiVaultScanContentRead(args.signal, series.bytesRead)
    const session = await publishResumableRead(args, read, series)
    if (!series.resumable) {
      return { session, resume: null }
    }
    return {
      session,
      resume: {
        state: read.state,
        byteOffset: series.byteOffset,
        mtimeMs: file.mtimeMs,
        sizeBytes: file.sizeBytes,
        channel: read.channel,
        skippedRecords: mergeSkippedTranscriptRecords(
          resume ? resume.skippedRecords : [],
          series.skippedRecords
        ),
        prefixHash: series.prefixHash,
        chunkSeries: { chunks: series.chunks, tailOffset: series.tailOffset }
      }
    }
  } catch (error) {
    closeFailedRead(read.channel, read.startOffset, error, args.signal)
    throw error
  }
}

async function findChunks(
  args: ResumableTranscriptReadArgs
): Promise<{ chunkPaths: string[] | null; verifiedTail: VerifiedTail }> {
  const { file } = args.candidate
  try {
    const chunkPaths = await listAntigravityChunkPaths(file.path, args.signal)
    return {
      chunkPaths,
      verifiedTail:
        chunkPaths && (await validateChunkSeriesResume(chunkPaths, file, args.resume, args.signal))
    }
  } catch (error) {
    if (!isCancelledRead(error, args.signal)) {
      const channel = new TranscriptMessageChannel()
      channel.beginRead({
        candidate: args.candidate,
        indexing: args.indexing,
        signal: args.signal,
        mode: 'replace',
        previousByteOffset: 0
      })
      channel.finishRead({ session: null, byteOffset: 0, incomplete: true, cancelled: false })
    }
    throw error
  }
}

/** The chunks read so far, with offsets as if the series were one file. */
type ChunkSeriesProgress = {
  chunks: ChunkSeriesResumeFile[]
  skippedRecords: SkippedTranscriptRecord[]
  bytesRead: number
  nextChunkOffset: number
  /** End of the last complete line, in the series and in its last chunk. */
  byteOffset: number
  tailOffset: number
  trailingPartialLine: string | null
  prefixHash: PrefixHasher | null
  resumable: boolean
  /** The read stopped at a chunk that is not a regular file, so this is no transcript. */
  foundNonFile: boolean
}

async function readChunks(
  args: ResumableTranscriptReadArgs,
  read: OpenTranscriptRead,
  chunkPaths: readonly string[],
  verifiedTail: VerifiedTail
): Promise<ChunkSeriesProgress> {
  const saved = verifiedTail ? args.resume!.chunkSeries! : null
  const firstIndex = verifiedTail ? verifiedTail.startChunkIndex : 0
  const firstStart = saved ? saved.tailOffset : 0
  const progress: ChunkSeriesProgress = {
    chunks: saved ? saved.chunks.slice(0, firstIndex) : [],
    skippedRecords: [],
    bytesRead: 0,
    nextChunkOffset: read.startOffset - firstStart,
    byteOffset: read.startOffset,
    tailOffset: firstStart,
    trailingPartialLine: null,
    prefixHash: read.prefixHash,
    resumable: true,
    foundNonFile: false
  }
  for (let index = firstIndex; index < chunkPaths.length; index++) {
    throwIfAiVaultScanCancelled(args.signal)
    const path = chunkPaths[index]
    const isLast = index === chunkPaths.length - 1
    const resumedTail = verifiedTail && index === firstIndex ? verifiedTail.tailChunkStat : null
    const start = index === firstIndex ? firstStart : 0
    const stat = resumedTail ?? (await lstatChunkOrFail(path, args.signal))
    if (!stat.isFile()) {
      progress.foundNonFile = true
      return progress
    }
    const savedChunk = resumedTail ? saved!.chunks[index] : null
    if (savedChunk && !isLast && stat.size === start && stat.mtimeMs === savedChunk.mtimeMs) {
      progress.chunks.push(savedChunk)
      progress.nextChunkOffset += stat.size
      continue
    }
    await readChunk(args, read, progress, { path, stat, start, isLast })
  }
  return progress
}

async function readChunk(
  { signal }: ResumableTranscriptReadArgs,
  { channel, state, prefixOffsets }: OpenTranscriptRead,
  progress: ChunkSeriesProgress,
  { path, stat, start, isLast }: { path: string; stat: Stats; start: number; isLast: boolean }
): Promise<void> {
  const chunkOffset = progress.nextChunkOffset
  const localOffsets =
    prefixOffsets && progress.prefixHash
      ? localChunkPrefixOffsets(prefixOffsets, chunkOffset, start)
      : undefined
  const consumed = await consumeCompleteJsonlLines({
    path,
    start,
    prefixHash: progress.prefixHash,
    prefixCheckpoints: localOffsets && {
      offsets: localOffsets,
      reached: (localOffset, digest) => channel.prefixReached(chunkOffset + localOffset, digest)
    },
    onLine: (line) => state.consumeLine(line),
    drain: () => channel.drain(),
    onLineBytes: state.consumeLineBytes?.bind(state),
    shouldStop: state.shouldStop?.bind(state),
    signal
  })

  progress.bytesRead += consumed.bytesRead
  for (const skipped of consumed.skippedRecords) {
    progress.skippedRecords.push({ ...skipped, byteOffset: chunkOffset + skipped.byteOffset })
  }
  progress.prefixHash = consumed.prefixHash ?? null
  const readThrough = start + consumed.bytesRead
  const observedSize = Math.max(stat.size, readThrough)
  // Refresh stat when an append landed mid-read so saved size and mtime stay paired.
  const savedStat =
    readThrough > stat.size ? await lstatChunkOrFail(path, signal).catch(() => stat) : stat
  // Never record unread growth on a non-final chunk as consumed; drop resume state instead.
  if (!isLast && savedStat.size > observedSize) {
    progress.resumable = false
  }
  progress.chunks.push({
    name: basename(path),
    size: isLast ? Math.max(savedStat.size, observedSize) : observedSize,
    mtimeMs: savedStat.mtimeMs,
    dev: savedStat.dev,
    ino: savedStat.ino
  })

  if (isLast) {
    progress.tailOffset = consumed.consumedThrough
    progress.byteOffset = chunkOffset + consumed.consumedThrough
    progress.trailingPartialLine = consumed.trailingPartialLine
    return
  }
  if (consumed.trailingPartialLine !== null) {
    state.consumeLine(consumed.trailingPartialLine)
  }
  if (consumed.consumedThrough !== observedSize) {
    // Unterminated non-final chunks break continuous byte hashing across chunk boundaries.
    progress.prefixHash = null
  }
  progress.nextChunkOffset += observedSize
}
