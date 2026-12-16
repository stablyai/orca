import { createHash } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { isZstdTranscriptPath } from '../../../../native-chat/transcript-streaming/transcript-zstd-decompression'

export type WorkerTranscriptSourceIdentity = {
  fingerprint: string
  size: number
  mtimeMs: number
}

const WORKER_TRANSCRIPT_BOUNDARY_CHECKPOINT_BYTES = 64

export function createWorkerTranscriptBoundaryCheckpoint(bytes: Uint8Array): string {
  return createHash('sha256')
    .update('worker-transcript-boundary-v1\0')
    .update(bytes)
    .digest('base64url')
    .slice(0, 32)
}

export function workerTranscriptBoundaryCheckpointStart(offset: number): number {
  return Math.max(0, offset - WORKER_TRANSCRIPT_BOUNDARY_CHECKPOINT_BYTES)
}

export function localWorkerTranscriptSourceIdentity(
  stats: BigIntStats
): WorkerTranscriptSourceIdentity | null {
  if (
    !stats.isFile() ||
    stats.size > BigInt(Number.MAX_SAFE_INTEGER) ||
    (stats.dev === 0n && stats.ino === 0n)
  ) {
    return null
  }
  return createIdentity(
    stats.dev.toString(),
    stats.ino.toString(),
    Number(stats.size),
    Number(stats.mtimeMs)
  )
}

/** Device, inode, size and nanosecond mtime and ctime: a rewrite restoring size and mtime
 *  still moves ctime. Null when the file system gives no stable identity to stamp. */
export function transcriptVersionStamp(stats: BigIntStats): string | null {
  if (!stats.isFile() || (stats.dev === 0n && stats.ino === 0n)) {
    return null
  }
  return [stats.dev, stats.ino, stats.size, stats.mtimeNs, stats.ctimeNs].join(':')
}

export function workerTranscriptSourceChanged(
  before: WorkerTranscriptSourceIdentity,
  after: WorkerTranscriptSourceIdentity | null,
  minimumSize: number,
  filePath?: string
): boolean {
  if (!after || before.fingerprint !== after.fingerprint) {
    return true
  }
  if (
    after.size < before.size ||
    after.size < minimumSize ||
    (filePath !== undefined &&
      workerTranscriptForwardCursorInvalid(filePath, minimumSize, after.size))
  ) {
    return true
  }
  // Same-size metadata movement cannot be append-only and may be an in-place replacement.
  return after.size === before.size && after.mtimeMs !== before.mtimeMs
}

/** Compressed transcripts cannot seek-read mid-file; only an EOF cursor stays valid without a full reload. */
export function workerTranscriptForwardCursorInvalid(
  filePath: string,
  startOffset: number,
  fileSize: number
): boolean {
  return startOffset > fileSize || (isZstdTranscriptPath(filePath) && startOffset < fileSize)
}

function createIdentity(
  dev: string,
  ino: string,
  size: number,
  mtimeMs: number
): WorkerTranscriptSourceIdentity {
  return {
    fingerprint: createHash('sha256')
      .update(JSON.stringify(['worker-transcript-file-v1', dev, ino]))
      .digest('base64url')
      .slice(0, 32),
    size,
    mtimeMs
  }
}
