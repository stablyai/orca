import type { Socket } from 'node:net'
import { NDJSON_MAX_LINE_BYTES } from '../../../../shared/json-stream/main-process-ndjson-framer'
import { recordDaemonStreamBacklogEvent } from './daemon-stream-backlog-probe'
import { DaemonStreamBackpressure } from './daemon-stream-backpressure'
import {
  accountDaemonStreamEntry,
  releaseDaemonStreamEntry
} from './daemon-stream-entry-accounting'
import { DaemonStreamHeldRefill } from './daemon-stream-held-refill'
import {
  clampToSafeBulkWriteSplitIndex,
  streamFramesFor
} from '../framing/daemon-stream-data-split'
import {
  STREAM_DATA_BATCH_INTERVAL_MS,
  createPendingStreamDataBatch,
  createStreamQueueEntry,
  type PendingStreamDataBatch
} from './daemon-stream-data-batch'
import type { DaemonEvent } from '../../protocol/daemon-stream-events'
import {
  appendDaemonStreamData,
  flushDaemonStreamSession,
  type DaemonStreamEnqueueOptions
} from './daemon-stream-data-entry'
import {
  evaluateDroppableEnqueue,
  refreshDroppableSessionMembership
} from './daemon-stream-droppable-membership'
import type { DaemonStreamDataBatcherOptions } from './daemon-stream-data-batcher-options'
import type { ConnectedDaemonClient } from '../../server/daemon-client-connections'

// Resolve framing at flush time so replacement streams use their own negotiated format.
type StreamDataClient = Pick<ConnectedDaemonClient, 'streamSocket' | 'streamFraming'>

// Keep the socket FIFO shallow so bulk output cannot bury interactive replies.
// Stay above the socket high-water mark so held writes have a drain wake-up.
const SHALLOW_SOCKET_WRITE_GATE_BYTES =
  process.env.ORCA_DAEMON_SHALLOW_SOCKET_GATE === '0' ? Number.POSITIVE_INFINITY : 128 * 1024
// Slice coalesced floods so one write cannot refill the socket far beyond the gate.
const BULK_WRITE_SLICE_CHARS = 64 * 1024
// Last resort for handles without pause support; actual memory bounds come from producer backpressure.
const HELD_WRITE_THROUGH_TOTAL_CHARS = 32 * 1024 * 1024
// Let small sessions bypass held floods when event-loop load defeats the interactive fast path.
const SMALL_SESSION_HOLD_BYPASS_CHARS = 4 * 1024

export class DaemonStreamDataBatcher {
  private readonly pendingByClient: Map<string, PendingStreamDataBatch>
  private readonly getClient: (clientId: string) => StreamDataClient | undefined
  private readonly maxLineBytes: number
  private readonly backpressure: DaemonStreamBackpressure | undefined
  private readonly heldRefill: DaemonStreamHeldRefill
  private readonly isSessionDroppable: (sessionId: string) => boolean
  private readonly salvageDroppedData: (dropped: string) => string

  constructor(
    getClient: (clientId: string) => StreamDataClient | undefined,
    options: DaemonStreamDataBatcherOptions = {}
  ) {
    this.pendingByClient = new Map()
    this.heldRefill = new DaemonStreamHeldRefill((clientId) => this.flush(clientId))
    this.getClient = getClient
    this.maxLineBytes = Math.max(1, options.maxLineBytes ?? NDJSON_MAX_LINE_BYTES)
    const isBackgroundDroppable = options.isSessionDroppable ?? (() => false)
    // Keep-tail dropping also lets stalled foreground producers run past unreachable consumers.
    this.isSessionDroppable = (sessionId) =>
      this.backpressure?.isStallReleased(sessionId) === true || isBackgroundDroppable(sessionId)
    this.salvageDroppedData = options.salvageDroppedData ?? (() => '')
    this.backpressure = options.onProducerBackpressureChanged
      ? new DaemonStreamBackpressure(
          options.onProducerBackpressureChanged,
          this.isSessionDroppable,
          (sessionId) => this.refreshSessionDroppability(sessionId),
          options
        )
      : undefined
  }

  enqueue(
    clientId: string,
    sessionId: string,
    data: string,
    options: DaemonStreamEnqueueOptions = {}
  ): void {
    const client = this.getClient(clientId)
    if (!client?.streamSocket || client.streamSocket.destroyed) {
      return
    }

    this.backpressure?.noteSessionOutput(sessionId)
    const batch = this.getOrCreateBatch(clientId)
    const queuedAfter = appendDaemonStreamData(batch, sessionId, data, options)
    const queuedBefore = queuedAfter - data.length
    const mayHaveDropped = evaluateDroppableEnqueue(
      batch,
      sessionId,
      queuedBefore,
      queuedAfter,
      this.isSessionDroppable,
      this.salvageDroppedData
    )
    this.updateBackpressure(clientId, batch, mayHaveDropped ? undefined : sessionId)

    if (
      options.flushImmediately === true &&
      (!batch.droppableQueuedSessionIds.has(sessionId) ||
        client.streamSocket.writableLength < SHALLOW_SOCKET_WRITE_GATE_BYTES) &&
      (batch.queuedCharsBySession.get(sessionId) ?? 0) <=
        (options.flushMaxChars ?? Number.POSITIVE_INFINITY)
    ) {
      this.flushSession(clientId, sessionId)
      return
    }
    if (!batch.timer) {
      batch.timer = setTimeout(() => this.flush(clientId), STREAM_DATA_BATCH_INTERVAL_MS)
    }
  }

  /** Preserve control events at their position in the session stream. */
  enqueueControlEvent(clientId: string, sessionId: string, control: DaemonEvent): void {
    const client = this.getClient(clientId)
    if (!client?.streamSocket || client.streamSocket.destroyed) {
      return
    }
    const batch = this.getOrCreateBatch(clientId)
    batch.queue.push(
      accountDaemonStreamEntry(
        batch,
        createStreamQueueEntry(sessionId, '', undefined, undefined, undefined, control)
      )
    )
    this.updateBackpressure(clientId, batch)
    if (!batch.timer) {
      batch.timer = setTimeout(() => this.flush(clientId), STREAM_DATA_BATCH_INTERVAL_MS)
    }
  }

  refreshSessionDroppability(sessionId: string): void {
    const droppable = this.isSessionDroppable(sessionId)
    refreshDroppableSessionMembership(this.pendingByClient.values(), sessionId, droppable)
    this.backpressure?.refresh()
  }

  private getOrCreateBatch(clientId: string): PendingStreamDataBatch {
    let batch = this.pendingByClient.get(clientId)
    if (!batch) {
      batch = createPendingStreamDataBatch()
      this.pendingByClient.set(clientId, batch)
    }
    return batch
  }

  queuedCharsForClient(clientId: string): number {
    return this.pendingByClient.get(clientId)?.queuedChars ?? 0
  }

  flush(clientId: string): void {
    const batch = this.pendingByClient.get(clientId)
    if (!batch) {
      return
    }

    if (batch.timer) {
      clearTimeout(batch.timer)
      batch.timer = null
    }

    const client = this.getClient(clientId)
    if (!client?.streamSocket || client.streamSocket.destroyed) {
      // Reconnection restores from the daemon model, so the disconnected stream copy can be discarded.
      this.clear(clientId)
      return
    }

    const socket = client.streamSocket
    const frames = streamFramesFor(client.streamFraming)
    // Holding one entry must hold that session's later entries to preserve byte order.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only widens null; native `tsc` narrows an annotated null to never in the loop.
    let heldSessions = null as Set<string> | null
    let retained: PendingStreamDataBatch['queue'] | null = null
    let writeSessionId = ''
    const dataSink = {
      write: (line: string | Buffer): void => this.write(clientId, writeSessionId, socket, line)
    }
    let queueHead = 0
    while (queueHead < batch.queue.length) {
      const entry = batch.queue[queueHead]!
      const socketDeep = (socket.writableLength ?? 0) >= SHALLOW_SOCKET_WRITE_GATE_BYTES
      const controlEvent = entry.control
      if (controlEvent !== undefined) {
        queueHead += 1
        // Holding gaps lets repeated background drops coalesce without filling the socket with markers.
        if (
          heldSessions?.has(entry.sessionId) === true ||
          (socketDeep && controlEvent.event === 'dataGap')
        ) {
          ;(heldSessions ??= new Set<string>()).add(entry.sessionId)
          ;(retained ??= []).push(entry)
          continue
        }
        releaseDaemonStreamEntry(batch, entry)
        // Control frames carry no output, so they earn the session no delivery credit.
        const control = frames.control(controlEvent)
        this.write(clientId, entry.sessionId, socket, control, undefined, false)
        continue
      }
      if (socketDeep && batch.queuedChars <= HELD_WRITE_THROUGH_TOTAL_CHARS) {
        const sessionHeld = batch.queuedCharsBySession.get(entry.sessionId) ?? 0
        if (
          heldSessions?.has(entry.sessionId) === true ||
          batch.droppableQueuedSessionIds.has(entry.sessionId) ||
          sessionHeld > SMALL_SESSION_HOLD_BYPASS_CHARS
        ) {
          // Hold bulk while small sessions bypass it; drain and refill callbacks resume flushing.
          ;(heldSessions ??= new Set<string>()).add(entry.sessionId)
          ;(retained ??= []).push(entry)
          queueHead += 1
          continue
        }
      } else if (socketDeep) {
        // Write through above the fallback cap for producers without pause support.
        recordDaemonStreamBacklogEvent('heldWriteThrough', {
          heldChars: batch.queuedChars,
          socketBufferedBytes: socket.writableLength ?? 0
        })
      }
      const end =
        entry.transformed || entry.data.length <= BULK_WRITE_SLICE_CHARS
          ? entry.data.length
          : clampToSafeBulkWriteSplitIndex(entry.data, BULK_WRITE_SLICE_CHARS)
      const slice = end === entry.data.length ? entry.data : entry.data.slice(0, end)
      const entrySequenceChars = entry.sequenceChars ?? entry.data.length
      const sliceSequenceChars = entry.transformed
        ? entrySequenceChars
        : entrySequenceChars === 0
          ? 0
          : slice.length
      if (end >= entry.data.length) {
        queueHead += 1
        releaseDaemonStreamEntry(batch, entry)
      } else {
        entry.data = entry.data.slice(end)
        const remainingSequenceChars = entrySequenceChars - sliceSequenceChars
        entry.sequenceChars =
          remainingSequenceChars === entry.data.length ? undefined : remainingSequenceChars
      }
      batch.queuedChars -= slice.length
      const sessionHeldAfter =
        (batch.queuedCharsBySession.get(entry.sessionId) ?? slice.length) - slice.length
      if (sessionHeldAfter <= 0) {
        batch.queuedCharsBySession.delete(entry.sessionId)
        batch.droppableQueuedSessionIds.delete(entry.sessionId)
      } else {
        batch.queuedCharsBySession.set(entry.sessionId, sessionHeldAfter)
      }
      writeSessionId = entry.sessionId
      frames.data(
        dataSink,
        entry.sessionId,
        slice,
        this.maxLineBytes,
        sliceSequenceChars,
        entry.seq,
        entry.transformed
      )
    }
    this.updateBackpressure(clientId, batch)
    if (retained !== null && retained.length > 0) {
      batch.queue = retained
      // Refill on a real frame's completion instead of waiting for the entire socket buffer to drain.
      if (!socket.destroyed) {
        const sessionId = retained[0].sessionId
        this.heldRefill.arm(clientId, frames.noop(sessionId), (line, complete) =>
          this.write(clientId, sessionId, socket, line, complete, false)
        )
      }
      return
    }
    this.pendingByClient.delete(clientId)
  }

  private write(
    clientId: string,
    sessionId: string,
    socket: Socket,
    line: string | Buffer,
    onComplete?: () => void,
    carriesSessionOutput = true
  ): void {
    if (this.backpressure) {
      this.backpressure.write(clientId, sessionId, socket, line, onComplete, carriesSessionOutput)
    } else {
      socket.write(line, onComplete)
    }
  }

  private updateBackpressure(
    clientId: string,
    batch: PendingStreamDataBatch,
    appended?: string
  ): void {
    this.backpressure?.setQueued(
      clientId,
      batch.queuedCharsBySession,
      batch.queuedMetadataBytesBySession,
      appended
    )
  }

  private flushSession(clientId: string, sessionId: string): void {
    const batch = this.pendingByClient.get(clientId)
    if (!batch) {
      return
    }

    const client = this.getClient(clientId)
    if (!client?.streamSocket || client.streamSocket.destroyed) {
      this.clear(clientId)
      return
    }

    const socket = client.streamSocket
    const frames = streamFramesFor(client.streamFraming)
    flushDaemonStreamSession(batch, sessionId, this.maxLineBytes, frames, (line, carries) =>
      this.write(clientId, sessionId, socket, line, undefined, carries)
    )
    if (batch.queue.length === 0) {
      this.pendingByClient.delete(clientId)
    }
    this.updateBackpressure(clientId, batch)
  }

  /** Preserve queued payloads while resetting state tied to the replaced socket. */
  replaceStream(clientId: string): void {
    const batch = this.pendingByClient.get(clientId)
    if (batch?.timer) {
      clearTimeout(batch.timer)
      batch.timer = null
    }
    this.heldRefill.clear(clientId)
    this.backpressure?.clear(clientId)
  }

  clear(clientId?: string): void {
    if (clientId !== undefined) {
      const batch = this.pendingByClient.get(clientId)
      if (batch?.timer) {
        clearTimeout(batch.timer)
      }
      this.pendingByClient.delete(clientId)
    } else {
      for (const batch of this.pendingByClient.values()) {
        if (batch.timer) {
          clearTimeout(batch.timer)
        }
      }
      this.pendingByClient.clear()
    }
    this.heldRefill.clear(clientId)
    this.backpressure?.clear(clientId)
  }
}
