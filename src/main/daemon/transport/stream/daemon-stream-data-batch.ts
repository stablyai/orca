import type { DaemonEvent } from '../../protocol/daemon-stream-events'

// Both daemon and main batch output; a short interval limits their combined echo delay.
// Windows Node stretches 2 ms to about 15; Bun does not, and its extra small writes slow typing during output.
export const STREAM_DATA_BATCH_INTERVAL_MS =
  process.platform === 'win32' && 'bun' in process.versions ? 4 : 2

// Keep control events at their stream position; empty payloads do not exempt their metadata from backpressure.
export type StreamQueueEntry = {
  sessionId: string
  data: string
  /** Source PTY characters represented; salvaged query copies advance the stream by zero. */
  sequenceChars: number | undefined
  seq: number | undefined
  transformed: boolean | undefined
  consumedColorQuery: true | undefined
  control: DaemonEvent | undefined
  retainedBytes: number
}

export function createStreamQueueEntry(
  sessionId: string,
  data: string,
  sequenceChars: number | undefined,
  seq: number | undefined,
  transformed: boolean | undefined,
  control: DaemonEvent | undefined,
  consumedColorQuery?: true
): StreamQueueEntry {
  return {
    sessionId,
    data,
    sequenceChars,
    seq,
    transformed,
    consumedColorQuery,
    control,
    retainedBytes: 0
  }
}

export type PendingStreamDataBatch = {
  timer: ReturnType<typeof setTimeout> | null
  queue: StreamQueueEntry[]
  queuedChars: number
  // Track each session so small replies can bypass other sessions' held floods.
  queuedCharsBySession: Map<string, number>
  queuedMetadataBytesBySession: Map<string, number>
  // Cache membership to keep steady-state enqueue constant-time.
  droppableQueuedSessionIds: Set<string>
  // Growth tightens the shared budget, requiring re-trimming even sessions that stopped producing.
  lastEvaluatedDroppableSessionCount?: number
  // A high-water mark remains safe after trims and partial drains, which only shrink a session.
  largestQueuedSessionChars: number
}

export function createPendingStreamDataBatch(): PendingStreamDataBatch {
  return {
    timer: null,
    queue: [],
    queuedChars: 0,
    largestQueuedSessionChars: 0,
    queuedCharsBySession: new Map(),
    queuedMetadataBytesBySession: new Map(),
    droppableQueuedSessionIds: new Set()
  }
}
