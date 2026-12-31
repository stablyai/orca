import { createStreamQueueEntry, type PendingStreamDataBatch } from './daemon-stream-data-batch'
import type { StreamFrames, StreamWriteChunk } from '../framing/daemon-stream-data-split'
import { accountDaemonStreamEntry } from './daemon-stream-entry-accounting'

export type DaemonStreamEnqueueOptions = {
  flushImmediately?: boolean
  flushMaxChars?: number
  rawLength?: number
  transformed?: boolean
  seq?: number
}

export function appendDaemonStreamData(
  batch: PendingStreamDataBatch,
  sessionId: string,
  data: string,
  options: DaemonStreamEnqueueOptions
): number {
  const queueLen = batch.queue.length
  const last = queueLen > 0 ? batch.queue[queueLen - 1] : undefined
  // Control and transformed spans mark indivisible source-stream positions.
  if (
    last !== undefined &&
    last.sessionId === sessionId &&
    last.control === undefined &&
    !last.transformed &&
    options.transformed !== true
  ) {
    last.data += data
    const rawLengthBefore = last.sequenceChars ?? last.data.length - data.length
    const combinedRawLength = rawLengthBefore + (options.rawLength ?? data.length)
    last.sequenceChars = combinedRawLength === last.data.length ? undefined : combinedRawLength
    last.seq = options.seq
  } else {
    batch.queue.push(
      accountDaemonStreamEntry(
        batch,
        createStreamQueueEntry(
          sessionId,
          data,
          options.rawLength === undefined || options.rawLength === data.length
            ? undefined
            : options.rawLength,
          options.seq,
          options.transformed ? true : undefined,
          undefined
        )
      )
    )
  }
  batch.queuedChars += data.length
  const queuedAfter = (batch.queuedCharsBySession.get(sessionId) ?? 0) + data.length
  batch.queuedCharsBySession.set(sessionId, queuedAfter)
  return queuedAfter
}

function clearSessionBatchState(batch: PendingStreamDataBatch, sessionId: string): void {
  batch.queuedCharsBySession.delete(sessionId)
  batch.queuedMetadataBytesBySession.delete(sessionId)
  batch.droppableQueuedSessionIds.delete(sessionId)
  if (batch.queue.length === 0 && batch.timer) {
    clearTimeout(batch.timer)
    batch.timer = null
  }
}

function writeDaemonStreamEntry(
  entry: PendingStreamDataBatch['queue'][number],
  maxLineBytes: number,
  frames: StreamFrames,
  write: (line: StreamWriteChunk, carriesSessionOutput?: boolean) => void
): void {
  const controlEvent = entry.control
  if (controlEvent !== undefined) {
    write(frames.control(controlEvent), false)
    return
  }
  frames.data(
    { write },
    entry.sessionId,
    entry.data,
    maxLineBytes,
    entry.sequenceChars ?? entry.data.length,
    entry.seq,
    entry.transformed
  )
}

function takeDaemonStreamSession(
  batch: PendingStreamDataBatch,
  sessionId: string
): PendingStreamDataBatch['queue'] {
  const queue = batch.queue
  let allMatch = true
  for (const entry of queue) {
    if (entry.sessionId !== sessionId) {
      allMatch = false
      break
    }
  }
  if (allMatch) {
    batch.queue = []
    batch.queuedChars = 0
    clearSessionBatchState(batch, sessionId)
    return queue
  }
  const flushed: PendingStreamDataBatch['queue'] = []
  const retained: PendingStreamDataBatch['queue'] = []
  for (const entry of queue) {
    if (entry.sessionId === sessionId) {
      flushed.push(entry)
      batch.queuedChars -= entry.data.length
    } else {
      retained.push(entry)
    }
  }
  batch.queue = retained
  clearSessionBatchState(batch, sessionId)
  return flushed
}

export function flushDaemonStreamSession(
  batch: PendingStreamDataBatch,
  sessionId: string,
  maxLineBytes: number,
  frames: StreamFrames,
  // False for control frames: they carry no output, so they earn no delivery credit.
  write: (line: StreamWriteChunk, carriesSessionOutput?: boolean) => void
): void {
  // Interactive keystrokes flush a single entry immediately; skip temporary queue arrays.
  if (batch.queue.length === 1) {
    const entry = batch.queue[0]
    if (entry !== undefined && entry.sessionId === sessionId) {
      batch.queue.length = 0
      batch.queuedChars = 0
      clearSessionBatchState(batch, sessionId)
      writeDaemonStreamEntry(entry, maxLineBytes, frames, write)
      return
    }
  }
  for (const entry of takeDaemonStreamSession(batch, sessionId)) {
    writeDaemonStreamEntry(entry, maxLineBytes, frames, write)
  }
}
