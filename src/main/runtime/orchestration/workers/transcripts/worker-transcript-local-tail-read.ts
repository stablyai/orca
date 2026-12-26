import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import { formatBytes } from '../../../../../shared/text/format-bytes'
import {
  readNativeChatTranscriptTailFile,
  type NativeChatLineDecoder
} from '../../../../native-chat/transcript-tail-reader'
import type { nativeChatTurnEvidenceObserverForAgent } from '../../../../native-chat/transcript-decoding/transcript-turn-evidence'
import {
  readLocalTranscriptPathBoundaryCheckpoint,
  readLocalTranscriptSourceIdentity
} from './worker-transcript-local-checkpoint'
import { workerTranscriptSourceChanged } from './worker-transcript-source-identity'
import { isZstdTranscriptPath } from '../../../../native-chat/transcript-streaming/transcript-zstd-decompression'
import {
  MAX_TRANSCRIPT_SCAN_BYTES,
  recordWarnings,
  sourceChanged
} from './worker-transcript-local-read'
import type {
  LocalTranscriptReadResult,
  TranscriptOlderBoundary,
  WorkerTranscriptOlderBoundary
} from './worker-transcript-local-read-types'
import { readCompressedLocalWorkerTranscriptPage } from './worker-transcript-compressed-tail-read'

type TailPage = Awaited<ReturnType<typeof readNativeChatTranscriptTailFile>>

/** `backward` scans one bounded window and reports where the next older page ends; messages
 *  `keep` leaves out of the response stay for that page. */
export async function readTailLocalWorkerTranscriptPage(
  filePath: string,
  args: {
    limit: number
    decode: NativeChatLineDecoder
    turnObserver: ReturnType<typeof nativeChatTurnEvidenceObserverForAgent>
    keep: (messages: readonly NativeChatMessage[], lineOffsets: readonly number[]) => number
    backward?: { endingAt?: TranscriptOlderBoundary }
  }
): Promise<LocalTranscriptReadResult> {
  const endingAt = args.backward?.endingAt
  if (args.backward && isZstdTranscriptPath(filePath)) {
    return readCompressedLocalWorkerTranscriptPage(filePath, { ...args, endingAt })
  }
  // The archive's plain twin came back, or it was unpacked: decompressed offsets don't carry over.
  if (endingAt && 'compressed' in endingAt) {
    return sourceChanged()
  }
  const before = await readLocalTranscriptSourceIdentity(filePath)
  if (!before) {
    return { ok: false, reason: 'transcript_unreadable', warnings: [] }
  }
  const windowed = args.backward !== undefined
  // A same-size rewrite or a shrink since issuance keeps the inode but not the older bytes.
  if (
    endingAt &&
    workerTranscriptSourceChanged(
      { ...before, size: endingAt.sourceSize, mtimeMs: endingAt.sourceMtimeMs },
      before,
      endingAt.offset
    )
  ) {
    return sourceChanged()
  }
  const page = await readNativeChatTranscriptTailFile(
    filePath,
    args.limit,
    args.decode,
    false,
    // A backward page reads the snapshot its cursor records, so a concurrent append can't put the
    // kept start past the recorded size.
    endingAt?.offset ?? (windowed ? before.size : undefined),
    null,
    undefined,
    undefined,
    false,
    args.turnObserver?.observe,
    windowed
      ? {
          bytes: MAX_TRANSCRIPT_SCAN_BYTES,
          placeholder: oversizedRecordPlaceholder,
          ...(endingAt?.recordEnd !== undefined ? { insideRecordEnd: endingAt.recordEnd } : {})
        }
      : undefined
  )
  const after = await readLocalTranscriptSourceIdentity(filePath)
  // A record start ends a page exactly there; only an offset inside a record ends lower.
  if (
    (endingAt && !endingAt.insideRecord && page.consumedTo !== endingAt.offset) ||
    workerTranscriptSourceChanged(before, after, page.consumedTo, filePath)
  ) {
    return sourceChanged()
  }
  const boundaryCheckpoint = await readLocalTranscriptPathBoundaryCheckpoint(
    filePath,
    before,
    page.consumedTo
  )
  const endCheckpoint =
    endingAt && page.consumedTo !== endingAt.offset
      ? await readLocalTranscriptPathBoundaryCheckpoint(filePath, before, endingAt.offset)
      : boundaryCheckpoint
  if (!boundaryCheckpoint || (endingAt && endCheckpoint !== endingAt.boundaryCheckpoint)) {
    return sourceChanged()
  }
  const dropped = page.messages.length - args.keep(page.messages, page.messageOffsets)
  const olderEdge = windowed ? olderPageEdge(page, dropped, endingAt) : null
  let older: WorkerTranscriptOlderBoundary | null = null
  if (olderEdge) {
    const checkpoint = await readLocalTranscriptPathBoundaryCheckpoint(
      filePath,
      before,
      olderEdge.offset
    )
    if (!checkpoint) {
      return sourceChanged()
    }
    older = {
      ...olderEdge,
      boundaryCheckpoint: checkpoint,
      sourceSize: before.size,
      sourceMtimeMs: before.mtimeMs
    }
  }
  const turn =
    page.malformedRecordCount || page.oversizedRecordCount
      ? undefined
      : args.turnObserver?.result(page.messageOffsets)
  return {
    ok: true,
    filePath,
    sourceFingerprint: before.fingerprint,
    boundaryCheckpoint,
    messages: page.messages,
    nextOffset: page.consumedTo,
    limited: windowed ? older !== null : page.hasMore,
    clipping: [],
    warnings: recordWarnings(page.malformedRecordCount, page.oversizedRecordCount),
    ...(turn ? { turn } : {}),
    ...(args.backward ? { older } : {})
  }
}

/** Marks the text block of a placeholder for a record too large to read. */
export const UNREADABLE_RECORD_PRESENTATION = 'unreadable-record'

/** A record too large to read keeps its place in a backward page. */
function oversizedRecordPlaceholder(id: string, bytes: number): NativeChatMessage {
  return {
    id,
    role: 'system',
    blocks: [
      {
        type: 'text',
        text: `(a transcript record too large to read was skipped: ${formatBytes(bytes)})`,
        presentation: UNREADABLE_RECORD_PRESENTATION
      }
    ],
    timestamp: null,
    source: 'transcript'
  }
}

/** Where the next older page ends, strictly below this one's end; null once the file start was
 *  read and nothing was dropped. */
function olderPageEdge(
  page: TailPage,
  dropped: number,
  endingAt: WorkerTranscriptOlderBoundary | undefined
): Pick<WorkerTranscriptOlderBoundary, 'offset' | 'insideRecord' | 'recordEnd'> | null {
  const { end, floor, oldestLineStart } = page.scan ?? { end: 0, floor: 0, oldestLineStart: 0 }
  // The oldest kept message: dropped and unscanned older messages stay for the next page.
  if (page.messages.length > 0 && (page.hasMore || dropped > 0 || oldestLineStart !== 0)) {
    return { offset: page.messageOffsets[dropped]! }
  }
  if (oldestLineStart === 0) {
    return null
  }
  // A window with no message: continue below its oldest complete line, so a record crossing the
  // floor is read whole next time.
  if (oldestLineStart !== null) {
    return { offset: oldestLineStart }
  }
  if (page.consumedTo > floor && page.consumedTo < end) {
    return { offset: page.consumedTo }
  }
  // No line starts in the window: one record longer than it, skipped one window per read. One
  // byte above the floor is inside it even when it starts at the floor, so the next end is lower.
  // Its line end is this window's end when the scan found one there, else an earlier window's.
  const recordEnd = page.consumedTo > floor ? page.consumedTo - 1 : endingAt?.recordEnd
  return {
    offset: floor + 1,
    insideRecord: true,
    ...(recordEnd !== undefined ? { recordEnd } : {})
  }
}
