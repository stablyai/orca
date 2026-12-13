import { createPrefixHasher } from '../../parse-cache/session-resume-points'
import { basename } from 'node:path'
import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import type {
  ChunkSeriesResumeFile,
  SessionParseResumePoint
} from '../../parse-cache/session-parse-cache-store'
import { consumeCompleteJsonlLines } from '../../parsing/session-scanner-jsonl-reader'
import {
  throwIfAiVaultScanCancelled,
  waitForAiVaultScan
} from '../../scan-lifecycle/ai-vault-scan-cancellation'
import { noteAiVaultScanContentRead } from '../../scan-lifecycle/ai-vault-scan-progress'
import type { ResumableSessionParseState, SessionFileCandidate } from '../../session-scanner-types'
import { TranscriptMessageChannel } from '../../transcripts/session-transcript-channel'
import {
  hasTranscriptConsumers,
  transcriptResumableOffsets
} from '../../transcripts/session-transcript-consumers'
import {
  mergeSkippedTranscriptRecords,
  type SkippedTranscriptRecord
} from '../../transcripts/session-transcript-record-budget'
import type { TranscriptReadStats } from '../../transcripts/session-transcript-reader'
import { listAntigravityChunkPaths } from './antigravity-chunk-fs'
import {
  localChunkPrefixOffsets,
  lstatChunkOrFail,
  validateChunkSeriesResume
} from './antigravity-chunk-resume-validation'

export type ChunkTranscriptReadArgs = {
  candidate: SessionFileCandidate
  platform: NodeJS.Platform
  resume: SessionParseResumePoint | null
  stateFactory: (messages: TranscriptMessageChannel) => ResumableSessionParseState
  stats?: TranscriptReadStats
  signal?: AbortSignal
  indexing?: boolean
  sessionForConsumers?: (session: AiVaultSession | null) => Promise<AiVaultSession | null>
}

export type ChunkTranscriptReadResult = {
  session: AiVaultSession | null
  resume: SessionParseResumePoint | null
}

/** Resume multi-file Antigravity chunk series across appends and chunk rotations. */
export async function readResumableAntigravityChunkTranscript(
  args: ChunkTranscriptReadArgs
): Promise<ChunkTranscriptReadResult> {
  const { file } = args.candidate
  let chunkPaths: string[] | null
  let verifiedResume: Awaited<ReturnType<typeof validateChunkSeriesResume>> = null
  try {
    chunkPaths = await listAntigravityChunkPaths(file.path, args.signal)
    if (chunkPaths !== null) {
      verifiedResume = await validateChunkSeriesResume(chunkPaths, file, args.resume, args.signal)
    }
  } catch (error) {
    if (args.signal?.aborted !== true && !(error instanceof Error && error.name === 'AbortError')) {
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
  if (chunkPaths === null) {
    return finishRejectedChunkSeries(args)
  }
  const verified = verifiedResume
  const canResume = verified !== null
  const savedSeries = canResume ? args.resume!.chunkSeries! : null

  const channel = canResume ? args.resume!.channel : new TranscriptMessageChannel()
  const state = canResume ? args.resume!.state.clone() : args.stateFactory(channel)
  const startChunkIndex = canResume ? verified.startChunkIndex : 0
  const firstChunkStartOffset = canResume ? savedSeries!.tailOffset : 0
  const startLogicalOffset = canResume ? args.resume!.byteOffset : 0
  const baseLogicalOffset = canResume ? startLogicalOffset - firstChunkStartOffset : 0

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

  let activePrefixHash = canResume
    ? (args.resume!.prefixHash?.copy() ?? null)
    : hasTranscriptConsumers()
      ? createPrefixHasher(args.candidate)
      : null
  const resumableOffsets =
    !canResume && activePrefixHash ? transcriptResumableOffsets(args.candidate) : null
  const prefixOffsets = resumableOffsets && resumableOffsets.size > 0 ? resumableOffsets : undefined

  channel.beginRead({
    candidate: args.candidate,
    indexing: args.indexing,
    signal: args.signal,
    mode: canResume ? 'append' : 'replace',
    previousByteOffset: startLogicalOffset,
    identity: () => state.identity?.() ?? null,
    prefixOffsets
  })

  try {
    const consumedChunks: ChunkSeriesResumeFile[] = canResume
      ? savedSeries!.chunks.slice(0, startChunkIndex)
      : []
    const skippedRecords: SkippedTranscriptRecord[] = []
    let logicalOffset = baseLogicalOffset
    let totalBytesRead = 0
    let tailOffset = firstChunkStartOffset
    let finalLogicalConsumedThrough = startLogicalOffset
    let finalTrailingPartialLine: string | null = null
    let resumeValid = true

    for (let index = startChunkIndex; index < chunkPaths.length; index++) {
      throwIfAiVaultScanCancelled(args.signal)
      const chunkPath = chunkPaths[index]
      const isLastChunk = index === chunkPaths.length - 1
      const chunkStartOffset = index === startChunkIndex ? firstChunkStartOffset : 0
      const chunkStat =
        index === startChunkIndex && canResume
          ? verified.tailChunkStat
          : await lstatChunkOrFail(chunkPath, args.signal)
      if (!chunkStat.isFile()) {
        if (args.stats && totalBytesRead > 0) {
          args.stats.bytesRead += totalBytesRead
        }
        const consumerSession = args.sessionForConsumers
          ? await waitForAiVaultScan(args.sessionForConsumers(null), args.signal)
          : null
        throwIfAiVaultScanCancelled(args.signal)
        channel.finishRead({ session: consumerSession, byteOffset: 0, incomplete: false })
        return { session: null, resume: null }
      }

      const savedTail = canResume && index === startChunkIndex ? savedSeries!.chunks[index] : null
      if (
        savedTail &&
        !isLastChunk &&
        chunkStat.size === chunkStartOffset &&
        chunkStat.mtimeMs === savedTail.mtimeMs
      ) {
        consumedChunks.push(savedTail)
        logicalOffset += chunkStat.size
        continue
      }

      const localOffsets =
        prefixOffsets && activePrefixHash
          ? localChunkPrefixOffsets(prefixOffsets, logicalOffset, chunkStartOffset)
          : undefined
      const readResult = await consumeCompleteJsonlLines({
        path: chunkPath,
        start: chunkStartOffset,
        prefixHash: activePrefixHash,
        prefixCheckpoints: localOffsets && {
          offsets: localOffsets,
          reached: (localOffset, digest) =>
            channel.prefixReached(logicalOffset + localOffset, digest)
        },
        onLine: (line) => state.consumeLine(line),
        drain: () => channel.drain(),
        onLineBytes: state.consumeLineBytes?.bind(state),
        shouldStop: state.shouldStop?.bind(state),
        signal: args.signal
      })

      totalBytesRead += readResult.bytesRead
      for (const skipped of readResult.skippedRecords) {
        skippedRecords.push({ ...skipped, byteOffset: logicalOffset + skipped.byteOffset })
      }
      activePrefixHash = readResult.prefixHash ?? null
      const readThrough = chunkStartOffset + readResult.bytesRead
      const observedSize = Math.max(chunkStat.size, readThrough)
      // Refresh stat when an append landed mid-read so saved size and mtime stay paired.
      const savedStat =
        readThrough > chunkStat.size
          ? await lstatChunkOrFail(chunkPath, args.signal).catch(() => chunkStat)
          : chunkStat
      // Never record unread growth on a non-final chunk as consumed; drop resume state instead.
      if (!isLastChunk && savedStat.size > observedSize) {
        resumeValid = false
      }
      consumedChunks.push({
        name: basename(chunkPath),
        size: isLastChunk ? Math.max(savedStat.size, observedSize) : observedSize,
        mtimeMs: savedStat.mtimeMs,
        dev: savedStat.dev,
        ino: savedStat.ino
      })

      if (!isLastChunk) {
        if (readResult.trailingPartialLine !== null) {
          state.consumeLine(readResult.trailingPartialLine)
        }
        if (readResult.consumedThrough !== observedSize) {
          // Unterminated non-final chunks break continuous byte hashing across chunk boundaries.
          activePrefixHash = null
        }
        logicalOffset += observedSize
      } else {
        tailOffset = readResult.consumedThrough
        finalLogicalConsumedThrough = logicalOffset + readResult.consumedThrough
        finalTrailingPartialLine = readResult.trailingPartialLine
      }
    }

    if (args.stats) {
      args.stats.bytesRead += totalBytesRead
    }
    noteAiVaultScanContentRead(args.signal, totalBytesRead)
    state.touchFile(file)

    let displayState = state
    if (finalTrailingPartialLine !== null) {
      const partialLine = finalTrailingPartialLine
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
      byteOffset: finalLogicalConsumedThrough,
      incomplete: false,
      prefixHash: activePrefixHash?.copy().digest('hex')
    })

    return {
      session,
      resume: resumeValid
        ? {
            state,
            byteOffset: finalLogicalConsumedThrough,
            mtimeMs: file.mtimeMs,
            sizeBytes: file.sizeBytes,
            channel,
            skippedRecords: mergeSkippedTranscriptRecords(
              canResume ? args.resume!.skippedRecords : [],
              skippedRecords
            ),
            prefixHash: activePrefixHash ?? null,
            chunkSeries: {
              chunks: consumedChunks,
              tailOffset
            }
          }
        : null
    }
  } catch (error) {
    channel.finishRead({
      session: null,
      byteOffset: startLogicalOffset,
      incomplete: true,
      cancelled:
        args.signal?.aborted === true || (error instanceof Error && error.name === 'AbortError')
    })
    throwIfAiVaultScanCancelled(args.signal)
    throw error
  }
}

async function finishRejectedChunkSeries(
  args: ChunkTranscriptReadArgs
): Promise<ChunkTranscriptReadResult> {
  const channel = new TranscriptMessageChannel()
  channel.beginRead({
    candidate: args.candidate,
    indexing: args.indexing,
    signal: args.signal,
    mode: 'replace',
    previousByteOffset: 0
  })
  try {
    const consumerSession = args.sessionForConsumers
      ? await waitForAiVaultScan(args.sessionForConsumers(null), args.signal)
      : null
    throwIfAiVaultScanCancelled(args.signal)
    channel.finishRead({ session: consumerSession, byteOffset: 0, incomplete: false })
    return { session: null, resume: null }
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
