// Bounded resume checkpoints and abortable handle I/O for append-only monolithic agy transcripts.

import type { BigIntStats } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { BoundedMap } from '#shared/collections/bounded-map'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import type { TranscriptReadState } from './antigravity-transcript-turn-overlay'

const ANCHOR_BYTES = 4096
const READ_CHUNK_BYTES = 64 * 1024
const MAX_CACHED_CHECKPOINTS = 32
const MAX_CHECKPOINT_CACHE_BYTES = 16 * 1024 * 1024
const MAX_SINGLE_CHECKPOINT_BYTES = 8 * 1024 * 1024
const CHECKPOINT_IDLE_TTL_MS = 3 * 60_000

/** Decoded state of a monolithic transcript up to `offset`, the byte after its last newline. */
type TranscriptCheckpoint = {
  state: TranscriptReadState
  offset: number
  stamp: string
  fileId: string | null
  head: Buffer
  tail: Buffer
}

export type TranscriptHandleGuard = {
  signal: AbortSignal
  stat: () => Promise<BigIntStats>
  read: (buf: Buffer, offset: number, length: number, position: number) => Promise<number>
  chunks: (start: number, checkAbort: () => void) => AsyncGenerator<Buffer>
  close: () => Promise<void>
}

type CachedTranscriptCheckpoint = {
  checkpoint: TranscriptCheckpoint
  storedAt: number
}

const checkpoints = new BoundedMap<string, CachedTranscriptCheckpoint>({
  maxEntries: MAX_CACHED_CHECKPOINTS,
  maxBytes: MAX_CHECKPOINT_CACHE_BYTES,
  maxEntryBytes: MAX_SINGLE_CHECKPOINT_BYTES,
  sizeOf: ({ checkpoint: c }, key) =>
    c.state.heapBytes + c.head.byteLength + c.tail.byteLength + 2 * key.length
})
let checkpointIdleSweepTimer: ReturnType<typeof setTimeout> | null = null

function clearCheckpointIdleSweepTimer(): void {
  if (checkpointIdleSweepTimer !== null) {
    clearTimeout(checkpointIdleSweepTimer)
    checkpointIdleSweepTimer = null
  }
}

function sweepIdleCheckpoints(): void {
  checkpointIdleSweepTimer = null
  const now = Date.now()
  let nextDelayMs: number | undefined
  for (const [filePath, entry] of checkpoints.entries()) {
    const ageMs = now - entry.storedAt
    if (ageMs >= CHECKPOINT_IDLE_TTL_MS) {
      checkpoints.delete(filePath)
    } else {
      nextDelayMs = Math.max(1_000, CHECKPOINT_IDLE_TTL_MS - ageMs)
      break
    }
  }
  if (nextDelayMs !== undefined) {
    checkpointIdleSweepTimer = setTimeout(sweepIdleCheckpoints, nextDelayMs)
    checkpointIdleSweepTimer.unref?.()
  }
}

function scheduleCheckpointIdleSweep(): void {
  if (checkpointIdleSweepTimer !== null || checkpoints.size === 0) {
    return
  }
  checkpointIdleSweepTimer = setTimeout(sweepIdleCheckpoints, CHECKPOINT_IDLE_TTL_MS)
  checkpointIdleSweepTimer.unref?.()
}

export function takeTranscriptCheckpoint(filePath: string): TranscriptCheckpoint | undefined {
  const entry = checkpoints.get(filePath)
  checkpoints.delete(filePath)
  if (checkpoints.size === 0) {
    clearCheckpointIdleSweepTimer()
  }
  return entry?.checkpoint
}

export function storeTranscriptCheckpoint(
  filePath: string,
  checkpoint: TranscriptCheckpoint
): void {
  if (checkpoints.set(filePath, { checkpoint, storedAt: Date.now() })) {
    scheduleCheckpointIdleSweep()
  }
}

/** Restores an untouched checkpoint after a transient failure without clobbering a newer entry. */
export function restoreTranscriptCheckpoint(
  filePath: string,
  checkpoint: TranscriptCheckpoint
): void {
  if (!checkpoints.has(filePath)) {
    storeTranscriptCheckpoint(filePath, checkpoint)
  }
}

type FileIdentityStats = Pick<BigIntStats, 'dev' | 'ino' | 'size'> & { birthtimeNs?: bigint }

// Fall back to birthtimeNs when ino is 0n (Windows FAT/SMB/virtual FS); anchors still catch rewrites if both are 0n.
function fileIdOf(info: Pick<FileIdentityStats, 'dev' | 'ino' | 'birthtimeNs'>): string | null {
  if (info.ino !== 0n) {
    return `${info.dev}:${info.ino}`
  }
  return info.birthtimeNs && info.birthtimeNs !== 0n
    ? `birth:${info.dev}:${info.birthtimeNs}`
    : null
}

export async function openTranscriptHandle(
  filePath: string,
  signal: AbortSignal
): Promise<TranscriptHandleGuard | null> {
  signal.throwIfAborted()
  const opening = open(filePath, 'r')
  let handle: FileHandle
  try {
    handle = await waitForPromiseWithSignal(opening, signal)
  } catch (error) {
    if (signal.aborted) {
      void opening.then(
        (late) => late.close().catch(() => {}),
        () => {}
      )
      throw error
    }
    const code = error instanceof Error && 'code' in error ? error.code : undefined
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR') {
      return null
    }
    throw error
  }
  const inflight = new Set<Promise<unknown>>()
  const run = <T>(op: Promise<T>): Promise<T> => {
    inflight.add(op)
    const clear = () => void inflight.delete(op)
    void op.then(clear, clear)
    return waitForPromiseWithSignal(op, signal)
  }
  const read = async (buf: Buffer, offset: number, length: number, position: number) =>
    (await run(handle.read(buf, offset, length, position))).bytesRead
  return {
    signal,
    stat: () => run(handle.stat({ bigint: true })),
    read,
    async *chunks(start: number, checkAbort: () => void): AsyncGenerator<Buffer> {
      const buffer = Buffer.allocUnsafe(READ_CHUNK_BYTES)
      for (let position = start; ;) {
        checkAbort()
        const bytesRead = await read(buffer, 0, buffer.length, position)
        checkAbort()
        if (bytesRead === 0) {
          return
        }
        position += bytesRead
        yield buffer.subarray(0, bytesRead)
      }
    },
    close: async () => {
      if (signal.aborted && inflight.size > 0) {
        // Don't block abort teardown on a stalled syscall; close once pending ops settle.
        void Promise.allSettled(inflight).then(() => handle.close().catch(() => {}))
        return
      }
      await handle.close().catch(() => {})
    }
  }
}

async function readExactBytes(
  guard: TranscriptHandleGuard,
  position: number,
  length: number
): Promise<Buffer | null> {
  const buffer = Buffer.allocUnsafe(length)
  for (let total = 0; total < length;) {
    const bytesRead = await guard.read(buffer, total, length - total, position + total)
    if (bytesRead === 0) {
      return null
    }
    total += bytesRead
  }
  return buffer
}

async function readAnchors(
  guard: TranscriptHandleGuard,
  offset: number,
  reuseHead?: Buffer
): Promise<{ head: Buffer; tail: Buffer } | null> {
  const length = Math.min(ANCHOR_BYTES, offset)
  if (offset <= ANCHOR_BYTES) {
    const slice = await readExactBytes(guard, 0, length)
    return slice ? { head: slice, tail: slice } : null
  }
  const [head, tail] = await Promise.all([
    reuseHead?.byteLength === length
      ? Promise.resolve(reuseHead)
      : readExactBytes(guard, 0, length),
    readExactBytes(guard, offset - length, length)
  ])
  return head && tail ? { head, tail } : null
}

/**
 * True when the open handle matches the checkpoint's identity, is not smaller than the checkpoint
 * offset, and matches the 4 KiB head and tail windows (middle bytes are not compared on growth).
 */
export async function isCheckpointCurrentOnHandle(
  guard: TranscriptHandleGuard,
  info: FileIdentityStats,
  checkpoint: TranscriptCheckpoint,
  stamp: string
): Promise<boolean> {
  const expectedOffset = BigInt(checkpoint.offset)
  if (
    fileIdOf(info) !== checkpoint.fileId ||
    info.size < expectedOffset ||
    // Same size with a new stamp means bytes were rewritten in place.
    (info.size === expectedOffset && stamp !== checkpoint.stamp)
  ) {
    return false
  }
  try {
    const anchors = await readAnchors(guard, checkpoint.offset)
    return (
      anchors !== null &&
      anchors.head.equals(checkpoint.head) &&
      anchors.tail.equals(checkpoint.tail)
    )
  } catch (error) {
    if (guard.signal.aborted) {
      throw error
    }
    return false
  }
}

export async function readCheckpointAnchorsOnHandle(
  guard: TranscriptHandleGuard,
  info: FileIdentityStats,
  offset: number,
  previous?: TranscriptCheckpoint
): Promise<{ head: Buffer; tail: Buffer; fileId: string | null } | null> {
  // Reject any offset that disagrees with the file size (e.g. invalid UTF-8 expansion or concurrent truncation).
  if (info.size !== BigInt(offset)) {
    return null
  }
  if (previous?.offset === offset) {
    return { head: previous.head, tail: previous.tail, fileId: previous.fileId }
  }
  try {
    const anchors = await readAnchors(guard, offset, previous?.head)
    return anchors && anchors.tail.at(-1) === 0x0a ? { ...anchors, fileId: fileIdOf(info) } : null
  } catch (error) {
    if (guard.signal.aborted) {
      throw error
    }
    return null
  }
}
