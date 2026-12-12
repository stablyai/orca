import { PTY_BATCH_FLUSH_CHUNK_CHARS } from './constants'
import { resolveSynchronizedOutputSafeSplit } from '../../../../shared/terminal/protocol/escape/terminal-synchronized-output-scan'
import type { PendingPtyData } from './pty-pending-data-drain-contract'

const CHUNK_COMPACT_THRESHOLD = 32

export function pendingPtyDataLength(pending: PendingPtyData): number {
  return pending.totalChars ?? pending.data.length
}

/** Materializes the full pending text; use only on cold paths (exit, cap overflow, small interactive redraws). */
export function pendingPtyDataText(pending: PendingPtyData): string {
  const { chunks } = pending
  if (!chunks) {
    return pending.data
  }
  const headIndex = pending.headIndex ?? 0
  const headOffset = pending.headOffset ?? 0
  if (headIndex >= chunks.length) {
    return ''
  }
  const first = headOffset > 0 ? chunks[headIndex].slice(headOffset) : chunks[headIndex]
  if (headIndex === chunks.length - 1) {
    return first
  }
  const parts: string[] = [first]
  for (let i = headIndex + 1; i < chunks.length; i++) {
    parts.push(chunks[i])
  }
  return parts.join('')
}

/** Appends incoming bytes without flattening existing queued chunks into a giant ConsString. */
export function appendPendingPtyChunkFields(
  existing: PendingPtyData,
  incoming: string
): Pick<PendingPtyData, 'data' | 'chunks' | 'headIndex' | 'headOffset' | 'totalChars'> {
  if (pendingPtyDataLength(existing) + incoming.length <= PTY_BATCH_FLUSH_CHUNK_CHARS) {
    return { data: pendingPtyDataText(existing) + incoming }
  }
  if (existing.chunks) {
    const chunks = existing.chunks
    const headIndex = existing.headIndex ?? 0
    const headOffset = existing.headOffset ?? 0
    const last = chunks.length - 1
    if (incoming.length > 0) {
      if (
        last > headIndex &&
        chunks[last].length + incoming.length <= PTY_BATCH_FLUSH_CHUNK_CHARS
      ) {
        chunks[last] += incoming
      } else {
        chunks.push(incoming)
      }
    }
    return {
      data: '',
      chunks,
      headIndex,
      headOffset,
      totalChars: (existing.totalChars ?? 0) + incoming.length
    }
  }
  if (existing.data.length === 0 || incoming.length === 0) {
    return { data: existing.data + incoming }
  }
  return {
    data: '',
    chunks: [existing.data, incoming],
    headIndex: 0,
    headOffset: 0,
    totalChars: existing.data.length + incoming.length
  }
}

/**
 * Gather one flush window and release fully consumed entries.
 */
export function takePendingPtyFlushSlice(
  pending: PendingPtyData,
  limit: number,
  indivisible: boolean
): { chunk: string; remainder: PendingPtyData | null } {
  const totalChars = pendingPtyDataLength(pending)
  if (indivisible || totalChars <= limit) {
    return { chunk: pendingPtyDataText(pending), remainder: null }
  }
  const chunks = pending.chunks ?? [pending.data]
  let headIndex = pending.headIndex ?? 0
  let headOffset = pending.headOffset ?? 0

  // The split scanner needs one extra character to distinguish a full window from the end.
  const windowSize = limit + 1
  let windowStr = ''
  if (chunks[headIndex].length - headOffset >= windowSize) {
    windowStr = chunks[headIndex].slice(headOffset, headOffset + windowSize)
  } else {
    const parts: string[] = []
    let gathered = 0
    let idx = headIndex
    let off = headOffset
    while (idx < chunks.length && gathered < windowSize) {
      const src = chunks[idx]
      const avail = src.length - off
      const take = Math.min(avail, windowSize - gathered)
      parts.push(off === 0 && take === src.length ? src : src.slice(off, off + take))
      gathered += take
      idx += 1
      off = 0
    }
    windowStr = parts.length === 1 ? parts[0] : parts.join('')
  }

  const splitAt = resolveSynchronizedOutputSafeSplit(windowStr, limit)
  const chunk = splitAt === windowStr.length ? windowStr : windowStr.slice(0, splitAt)
  const remainingChars = totalChars - chunk.length
  if (remainingChars <= 0) {
    return { chunk, remainder: null }
  }

  // Advance head pointers and drop references to fully consumed chunks for immediate GC.
  let toAdvance = chunk.length
  while (toAdvance > 0 && headIndex < chunks.length) {
    const avail = chunks[headIndex].length - headOffset
    if (toAdvance < avail) {
      headOffset += toAdvance
      toAdvance = 0
    } else {
      toAdvance -= avail
      chunks[headIndex] = ''
      headIndex += 1
      headOffset = 0
    }
  }
  let nextChunks = chunks
  if (headIndex >= CHUNK_COMPACT_THRESHOLD && headIndex * 2 >= chunks.length) {
    nextChunks = chunks.slice(headIndex)
    headIndex = 0
  }

  return {
    chunk,
    remainder: {
      data: '',
      chunks: nextChunks,
      headIndex,
      headOffset,
      totalChars: remainingChars
    }
  }
}
