// Bounded resume checkpoints and abortable handle I/O for append-only monolithic agy transcripts.

import type { BigIntStats } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { BoundedMap } from '#shared/collections/bounded-map'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { unrefTimer } from '#shared/timers/unref-timer'
import type { TranscriptReadState } from './antigravity-transcript-turn-overlay'

const ANCHOR_BYTES = 4096
const READ_CHUNK_BYTES = 64 * 1024
const MAX_CACHED_CHECKPOINTS = 128
const MAX_CHECKPOINT_CACHE_BYTES = 64 * 1024 * 1024
const MAX_SINGLE_CHECKPOINT_BYTES = 32 * 1024 * 1024
const CHECKPOINT_IDLE_EVICT_MS = 5 * 60_000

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

const checkpoints = new BoundedMap<string, TranscriptCheckpoint>({
  maxEntries: MAX_CACHED_CHECKPOINTS,
  maxBytes: MAX_CHECKPOINT_CACHE_BYTES,
  maxEntryBytes: MAX_SINGLE_CHECKPOINT_BYTES,
  sizeOf: (c, key) => c.state.heapBytes + c.head.byteLength + c.tail.byteLength + 2 * key.length
})

let checkpointIdleTimer: ReturnType<typeof setTimeout> | null = null

function armCheckpointIdleEviction(): void {
  if (checkpointIdleTimer !== null) {
    clearTimeout(checkpointIdleTimer)
    checkpointIdleTimer = null
  }
  if (checkpoints.size === 0) {
    return
  }
  checkpointIdleTimer = setTimeout(() => {
    checkpointIdleTimer = null
    checkpoints.clear()
  }, CHECKPOINT_IDLE_EVICT_MS)
  unrefTimer(checkpointIdleTimer)
}

export function takeTranscriptCheckpoint(filePath: string): TranscriptCheckpoint | undefined {
  const checkpoint = checkpoints.get(filePath)
  if (checkpoints.delete(filePath)) {
    armCheckpointIdleEviction()
  }
  return checkpoint
}

export function storeTranscriptCheckpoint(
  filePath: string,
  checkpoint: TranscriptCheckpoint
): void {
  if (checkpoints.set(filePath, checkpoint)) {
    armCheckpointIdleEviction()
  }
}

/** Restores an untouched checkpoint after a transient failure without clobbering a newer entry. */
export function restoreTranscriptCheckpoint(
  filePath: string,
  checkpoint: TranscriptCheckpoint
): void {
  if (!checkpoints.has(filePath) && checkpoints.set(filePath, checkpoint)) {
    armCheckpointIdleEviction()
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
