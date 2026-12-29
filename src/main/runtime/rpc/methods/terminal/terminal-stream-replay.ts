import {
  EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE,
  scanTerminalReplyQuerySequences,
  type TerminalReplyQuerySequence
} from '../../../../../shared/terminal/protocol/queries/terminal-reply-query-scan'
import type { PublishedTerminalOutput } from '../../../terminal/output/terminal-published-output-ring'
import {
  iterateTerminalOutputFrameChunks,
  type TerminalOutputFrameChunk,
  type TerminalOutputMeta
} from '../../terminal/terminal-output-frame-chunks'
import {
  measureTerminalStreamByteLength,
  terminalStreamByteLength
} from '../../terminal/terminal-stream-byte-length'
import {
  TERMINAL_MULTIPLEX_PENDING_MAX_BYTES,
  TERMINAL_STREAM_CHUNK_BYTES
} from '#shared/terminal/stream/terminal-multiplex-flow-control'
import type { TerminalMultiplexStream, TerminalOutputChunk } from './terminal-stream-types'

export function appendPendingMultiplexOutput(
  stream: TerminalMultiplexStream,
  data: string,
  meta?: TerminalOutputMeta
): void {
  const remainingBudget = Math.max(
    1,
    TERMINAL_MULTIPLEX_PENDING_MAX_BYTES - stream.pendingOutputBytes
  )
  const measurement = measureTerminalStreamByteLength(data, {
    stopAfterBytes: remainingBudget
  })
  stream.pendingOutput.push({ data, bytes: measurement.byteLength, meta })
  stream.pendingOutputBytes += measurement.byteLength
  const trimmed = trimPendingOutputToBudget(stream.pendingOutput, stream.pendingOutputBytes)
  stream.pendingOutputBytes = trimmed.bytes
  stream.pendingOutputOverflowed ||= trimmed.overflowed
  // One block over the whole budget leaves nothing behind for a later discard to read its position from.
  stream.droppedThroughSeq = trimmed.omitted.at(-1)?.meta?.seq ?? stream.droppedThroughSeq
}

export function getOutputAfterSnapshotSeq(
  chunk: TerminalOutputChunk,
  snapshotSeq: number | undefined
): TerminalOutputChunk | null {
  if (
    typeof snapshotSeq !== 'number' ||
    typeof chunk.meta?.seq !== 'number' ||
    typeof chunk.meta.rawLength !== 'number'
  ) {
    return chunk
  }
  if (chunk.meta.seq <= snapshotSeq) {
    return null
  }
  const chunkStartSeq = chunk.meta.seq - chunk.meta.rawLength
  if (chunkStartSeq >= snapshotSeq) {
    return chunk
  }
  if (chunk.meta.transformed) {
    return null
  }
  const offset = snapshotSeq - chunkStartSeq
  return {
    data: chunk.data.slice(offset),
    bytes: chunk.bytes,
    meta: {
      ...chunk.meta,
      rawLength: chunk.meta.rawLength - offset
    }
  }
}

/** Queries a snapshot covered, to replay once; none without a seq, all for `Infinity`.
 *  CAN keeps a replay's partial escape from swallowing them; the tail then re-arms it for the live suffix. */
export function snapshotCoveredQueryReplay(
  queries: readonly TerminalReplyQuerySequence[],
  coveredThroughSeq: number | undefined,
  escapeTail: string
): string {
  if (coveredThroughSeq === undefined) {
    return ''
  }
  const data = queries
    .filter((query) =>
      // With a tail, live bytes finish a query the snapshot cut, so replaying it would answer twice.
      escapeTail ? query.endSeq <= coveredThroughSeq : query.startSeq < coveredThroughSeq
    )
    .map((query) => query.data)
    .join('')
  return data && escapeTail ? `\x18${data}${escapeTail}` : data
}

/** A buffered chunk's output past the snapshot. Without an escape tail, a query the snapshot cut loses its suffix;
 *  with one, the phone's image ends inside that query and the suffix finishes it. */
export function bufferedOutputAfterSnapshot(
  item: TerminalOutputChunk,
  snapshotSeq: number | undefined,
  queries: readonly TerminalReplyQuerySequence[],
  escapeTail: string
): { data: string; meta?: TerminalOutputMeta } | null {
  const uncovered = getOutputAfterSnapshotSeq(item, snapshotSeq)
  let data = uncovered?.data ?? ''
  let meta = uncovered?.meta
  if (
    data &&
    data !== item.data &&
    !escapeTail &&
    typeof snapshotSeq === 'number' &&
    typeof item.meta?.seq === 'number' &&
    typeof item.meta.rawLength === 'number'
  ) {
    data = stripSnapshotBoundaryQuerySuffixes(data, snapshotSeq, snapshotSeq, queries)
    if (!item.meta.transformed && item.meta.rawLength === item.data.length) {
      meta = { ...item.meta, rawLength: data.length }
    }
  }
  return data ? { data, meta } : null
}

function stripSnapshotBoundaryQuerySuffixes(
  data: string,
  dataStartSeq: number,
  snapshotSeq: number,
  queries: readonly TerminalReplyQuerySequence[]
): string {
  let output = ''
  let offset = 0
  for (const query of queries) {
    if (query.startSeq >= snapshotSeq || query.endSeq <= snapshotSeq) {
      continue
    }
    const removeStart = Math.max(0, query.startSeq - dataStartSeq)
    const removeEnd = Math.min(data.length, query.endSeq - dataStartSeq)
    if (removeEnd <= offset || removeStart >= data.length) {
      continue
    }
    output += data.slice(offset, removeStart)
    offset = removeEnd
  }
  return output + data.slice(offset)
}

/* oxlint-disable no-control-regex -- ESC, C1 and controls executed without leaving ESC */
const STRING_START = /\x1b[\]PX^_]|[\x90\x98\x9d-\x9f]/
const EXECUTES_AFTER_ESC = /\x1b[\x00-\x17\x19\x1c-\x1f\x7f]+/g
/* oxlint-enable no-control-regex */

/** Joins a resume gap into one chunk ending at its last seq, without the reply queries the desktop already answered.
 * Color-scheme subscribe/withdraw are mode state, not queries, so they stay. */
export function buildResumeGapChunk(
  output: PublishedTerminalOutput[],
  before = ''
): TerminalOutputChunk | null {
  const last = output.at(-1)
  if (!last) {
    return null
  }
  const raw = output.map((chunk) => chunk.data).join('')
  const bytes = terminalStreamByteLength(raw)
  if (before) {
    before = before.replace(EXECUTES_AFTER_ESC, '\x1b')
  }
  const previous = before
    ? { pending: before, pendingStartSeq: -before.length }
    : EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE
  const recovery = { ascii: bytes === raw.length, resume: true }
  let joined = recovery.ascii ? raw : raw.replaceAll('\uFEFF', '')
  let scan = scanTerminalReplyQuerySequences(joined, 0, previous, recovery)
  if (scan.hasEscControl) {
    // Keep C0 effects executed in ESC and restart ESC so the scanner recognizes the following query.
    joined = before.endsWith('\x1b')
      ? `\x1b${joined}`.replace(EXECUTES_AFTER_ESC, '$&\x1b').slice(1)
      : joined.replace(EXECUTES_AFTER_ESC, '$&\x1b')
    scan = scanTerminalReplyQuerySequences(joined, 0, previous, recovery)
  }
  let data = ''
  let offset = 0
  let removed = false
  for (const query of scan.queries) {
    if (!removed || offset < query.startSeq) {
      const retained = joined.slice(offset, Math.max(0, query.startSeq))
      // Close known non-query strings. Cancel a split query or unknown prefix without dispatching it.
      const finish =
        query.startSeq >= 0 &&
        query.data[0] === '\x1b' &&
        STRING_START.test(removed ? retained : before + retained)
      data += retained + (finish ? '\x1b\\' : '\x18')
    }
    if (query.retained) {
      data += query.retained
    }
    removed = true
    offset = query.endSeq
  }
  data = removed ? data + joined.slice(offset) : raw
  const rawLength = output.reduce((total, chunk) => total + chunk.rawLength, 0)
  const cwd = output.findLast((chunk) => chunk.cwd !== undefined)?.cwd
  const outputBytes = removed ? terminalStreamByteLength(data) : bytes
  return {
    data,
    bytes: outputBytes,
    meta: {
      seq: last.seq,
      rawLength,
      ...(removed && outputBytes > TERMINAL_STREAM_CHUNK_BYTES ? { filteredReplay: 'start' } : {}),
      ...(removed || data.length !== rawLength || output.some((chunk) => chunk.transformed)
        ? { transformed: true }
        : {}),
      // The batcher sends this as a Metadata frame, as it did for each live chunk.
      ...(cwd !== undefined ? { cwd } : {})
    }
  }
}

export function appendAckPendingOutput(
  stream: TerminalMultiplexStream,
  chunk: TerminalOutputFrameChunk,
  maxBytes: number
): TerminalOutputFrameChunk[] {
  stream.ackPendingOutput.push(chunk)
  stream.ackPendingOutputBytes += chunk.bytes.byteLength
  const trimmed = trimHeadToBudget(
    stream.ackPendingOutput,
    stream.ackPendingOutputBytes,
    (pending) => pending.bytes.byteLength,
    maxBytes
  )
  stream.ackPendingOutputBytes = trimmed.bytes
  stream.ackPendingOutputOverflowed ||= trimmed.overflowed
  return trimmed.omitted
}

export function trimPendingOutputToBudget(
  pendingOutput: TerminalOutputChunk[],
  pendingOutputBytes: number
): { bytes: number; overflowed: boolean; omitted: TerminalOutputChunk[] } {
  return trimHeadToBudget(
    pendingOutput,
    pendingOutputBytes,
    (chunk) => chunk.bytes,
    TERMINAL_MULTIPLEX_PENDING_MAX_BYTES
  )
}

function trimHeadToBudget<T>(
  items: T[],
  bytes: number,
  sizeOf: (item: T) => number,
  maxBytes: number
): { bytes: number; overflowed: boolean; omitted: T[] } {
  let omittedCount = 0
  while (bytes > maxBytes && omittedCount < items.length) {
    bytes -= sizeOf(items[omittedCount]!)
    omittedCount += 1
  }
  const omitted = omittedCount > 0 ? items.splice(0, omittedCount) : []
  return { bytes, overflowed: omittedCount > 0, omitted }
}

export function trimPendingOutputCoveredBySnapshot(
  pendingOutput: TerminalOutputChunk[],
  snapshotSeq: number | undefined
): { chunks: TerminalOutputChunk[]; bytes: number } {
  if (typeof snapshotSeq !== 'number') {
    return {
      chunks: pendingOutput,
      bytes: pendingOutput.reduce((sum, chunk) => sum + chunk.bytes, 0)
    }
  }
  const chunks: TerminalOutputChunk[] = []
  let bytes = 0
  for (const chunk of pendingOutput) {
    const chunkSeq = chunk.meta?.seq
    const rawLength = chunk.meta?.rawLength ?? chunk.data.length
    if (typeof chunkSeq !== 'number' || rawLength !== chunk.data.length) {
      chunks.push(chunk)
      bytes += chunk.bytes
      continue
    }
    const startSeq = chunkSeq - rawLength
    if (snapshotSeq >= chunkSeq) {
      continue
    }
    if (snapshotSeq <= startSeq) {
      chunks.push(chunk)
      bytes += chunk.bytes
      continue
    }
    const data = chunk.data.slice(snapshotSeq - startSeq)
    const slicedBytes = terminalStreamByteLength(data)
    chunks.push({ data, bytes: slicedBytes, meta: undefined })
    bytes += slicedBytes
  }
  return { chunks, bytes }
}

export function* iterateTerminalStreamTextPayloads(
  data: string
): Generator<Uint8Array<ArrayBufferLike>> {
  if (!data) {
    return
  }
  for (const chunk of iterateTerminalOutputFrameChunks(data, undefined, 'text')) {
    yield chunk.bytes
  }
}

export function isTerminalReadPayloadIncomplete(read: {
  truncated: boolean
  limited?: boolean
}): boolean {
  // Limited preview is incomplete even when retained history was not truncated.
  return read.truncated || read.limited === true
}

export function normalizeMultiplexSnapshotScrollbackRows(
  value: number | undefined
): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined
  }
  return Math.max(0, Math.min(50_000, Math.floor(value)))
}

export function requestedSnapshotScrollbackCandidates(requestedRows: number | undefined): number[] {
  const candidates = [requestedRows ?? 0, 1000, 500, 250, 100, 25, 0]
    .filter((rows): rows is number => typeof rows === 'number')
    .map((rows) => Math.max(0, Math.min(50_000, Math.floor(rows))))
  return [...new Set(candidates)]
}
