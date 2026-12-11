import { resolveSynchronizedOutputSafeSplit } from '../../../../shared/terminal/protocol/escape/terminal-synchronized-output-scan'
import type { PendingPtyData, PendingPtyChunkBuffer } from './pty-pending-data-drain-contract'

const CHUNK_QUEUE_COMPACT_HEAD_INDEX = 64

export function pendingPtyDataLength(
  pending: Pick<PendingPtyData, 'data' | 'chunkBuffer'> | undefined
): number {
  if (!pending) {
    return 0
  }
  return pending.chunkBuffer ? pending.chunkBuffer.totalChars : pending.data.length
}

export function flattenPendingPtyData(pending: PendingPtyData): string {
  const buf = pending.chunkBuffer
  if (!buf) {
    return pending.data
  }
  if (buf.totalChars === 0 || buf.headIndex >= buf.chunks.length) {
    return ''
  }
  const first =
    buf.headOffset > 0 ? buf.chunks[buf.headIndex].slice(buf.headOffset) : buf.chunks[buf.headIndex]
  if (buf.headIndex === buf.chunks.length - 1) {
    return first
  }
  const parts = [first]
  for (let i = buf.headIndex + 1; i < buf.chunks.length; i += 1) {
    parts.push(buf.chunks[i])
  }
  return parts.join('')
}

export function appendToPendingChunkBuffer(
  existing: PendingPtyData,
  data: string
): PendingPtyChunkBuffer {
  const existingBuf = existing.chunkBuffer
  if (existingBuf) {
    if (data.length > 0) {
      existingBuf.chunks.push(data)
    }
    // Return a fresh header so callers comparing old vs new totalChars observe the delta.
    return {
      chunks: existingBuf.chunks,
      headIndex: existingBuf.headIndex,
      headOffset: existingBuf.headOffset,
      totalChars: existingBuf.totalChars + data.length
    }
  }
  const chunks: string[] = []
  if (existing.data.length > 0) {
    chunks.push(existing.data)
  }
  if (data.length > 0) {
    chunks.push(data)
  }
  return {
    chunks,
    headIndex: 0,
    headOffset: 0,
    totalChars: existing.data.length + data.length
  }
}

function readPrefixChars(buf: PendingPtyChunkBuffer, count: number): string {
  const firstChunk = buf.chunks[buf.headIndex]
  const firstAvail = firstChunk.length - buf.headOffset
  if (firstAvail >= count) {
    return buf.headOffset === 0 && firstChunk.length === count
      ? firstChunk
      : firstChunk.slice(buf.headOffset, buf.headOffset + count)
  }
  const parts = [buf.headOffset > 0 ? firstChunk.slice(buf.headOffset) : firstChunk]
  let collected = firstAvail
  for (let i = buf.headIndex + 1; i < buf.chunks.length && collected < count; i += 1) {
    const piece = buf.chunks[i]
    const need = count - collected
    if (piece.length <= need) {
      parts.push(piece)
      collected += piece.length
    } else {
      parts.push(piece.slice(0, need))
      collected += need
    }
  }
  return parts.join('')
}

function advanceChunkBuffer(buf: PendingPtyChunkBuffer, consumed: number): PendingPtyChunkBuffer {
  let remaining = consumed
  let { headIndex, headOffset } = buf
  while (remaining > 0 && headIndex < buf.chunks.length) {
    const avail = buf.chunks[headIndex].length - headOffset
    if (remaining < avail) {
      headOffset += remaining
      remaining = 0
    } else {
      remaining -= avail
      // Release consumed chunk references so GC can reclaim them before the full backlog drains.
      buf.chunks[headIndex] = ''
      headIndex += 1
      headOffset = 0
    }
  }
  const totalChars = buf.totalChars - consumed
  if (headIndex >= CHUNK_QUEUE_COMPACT_HEAD_INDEX) {
    return {
      chunks: buf.chunks.slice(headIndex),
      headIndex: 0,
      headOffset,
      totalChars
    }
  }
  return {
    chunks: buf.chunks,
    headIndex,
    headOffset,
    totalChars
  }
}

export type TakenPendingFlushChunk = {
  chunk: string
  remainder?: Pick<PendingPtyData, 'data' | 'chunkBuffer'>
}

export function takePendingPtyFlushChunk(
  pending: PendingPtyData,
  maxChars: number,
  indivisible: boolean
): TakenPendingFlushChunk {
  const buf = pending.chunkBuffer
  if (!buf) {
    const { data } = pending
    if (indivisible || data.length <= maxChars) {
      return { chunk: data }
    }
    const splitAt = resolveSynchronizedOutputSafeSplit(data, maxChars)
    if (splitAt >= data.length) {
      return { chunk: data }
    }
    return {
      chunk: data.slice(0, splitAt),
      remainder: { data: data.slice(splitAt) }
    }
  }
  if (indivisible || buf.totalChars <= maxChars) {
    return { chunk: flattenPendingPtyData(pending) }
  }
  // Pass maxChars + 1 chars so resolveSynchronizedOutputSafeSplit sees length > limit without flattening the whole backlog.
  const prefix = readPrefixChars(buf, maxChars + 1)
  const splitAt = resolveSynchronizedOutputSafeSplit(prefix, maxChars)
  const chunk = splitAt === prefix.length ? prefix : prefix.slice(0, splitAt)
  if (splitAt >= buf.totalChars) {
    return { chunk }
  }
  const nextBuf = advanceChunkBuffer(buf, splitAt)
  return {
    chunk,
    remainder: { data: '', chunkBuffer: nextBuf }
  }
}
