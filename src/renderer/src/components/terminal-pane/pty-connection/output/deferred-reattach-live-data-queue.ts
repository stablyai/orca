import type { PtyDataMeta } from '../../pty-transport/delivery/pty-dispatcher'
import {
  EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE,
  scanTerminalReplyQuerySequences
} from '#shared/terminal/protocol/queries/terminal-reply-query-scan'
import { flattenRetainedSlice } from '../../../../../../shared/text/flatten-retained-slice'
import {
  keptSuffixMeta,
  markedAfterEviction
} from '../../pty-transport/delivery/terminal-stream-position'

export const MAX_DEFERRED_REATTACH_LIVE_CHARS = 512 * 1024
export const MAX_DEFERRED_REATTACH_LIVE_CHUNKS = 1_024

const MAX_EVICTED_QUERIES = 64
const COMPACTION_MIN_HEAD = 64

export type DeferredReattachLiveDataChunk = {
  data: string
  ptyId: string | null
  streamGeneration: number
  /** How many host images had arrived when this chunk did. */
  imagesBefore: number
  meta?: PtyDataMeta
  ackCredit?: () => void
}

export class DeferredReattachLiveDataQueue {
  private chunks: (DeferredReattachLiveDataChunk | undefined)[] = []
  private head = 0
  private retainedChars = 0
  private streamGeneration: number | null = null
  private evictedQueries: string[] = []
  private evictedQueryScan = EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE
  private evictedChars = 0

  enqueue(chunk: DeferredReattachLiveDataChunk): void {
    if (this.streamGeneration !== null && this.streamGeneration !== chunk.streamGeneration) {
      this.discard()
    }
    this.streamGeneration = chunk.streamGeneration

    const oversized = chunk.data.length > MAX_DEFERRED_REATTACH_LIVE_CHARS
    const queuedChunk = oversized
      ? {
          ...chunk,
          data: flattenRetainedSlice(chunk.data.slice(-MAX_DEFERRED_REATTACH_LIVE_CHARS)),
          meta: keptSuffixMeta(chunk.meta, chunk.data.length, MAX_DEFERRED_REATTACH_LIVE_CHARS)
        }
      : chunk
    if (oversized) {
      this.noteEvicted(chunk.data.slice(0, -MAX_DEFERRED_REATTACH_LIVE_CHARS))
    }
    this.chunks.push(queuedChunk)
    this.retainedChars += queuedChunk.data.length

    let dropped = oversized
    while (
      this.retainedChunkCount > 1 &&
      (this.retainedChunkCount > MAX_DEFERRED_REATTACH_LIVE_CHUNKS ||
        this.retainedChars > MAX_DEFERRED_REATTACH_LIVE_CHARS)
    ) {
      const removed = this.chunks[this.head]
      this.chunks[this.head] = undefined
      this.head += 1
      if (removed) {
        this.retainedChars -= removed.data.length
        this.noteEvicted(removed.data)
        removed.ackCredit?.()
      }
      dropped = true
    }

    const oldest = this.chunks[this.head]
    if (dropped && oldest) {
      // App bytes after a gap start at an unknown parser boundary.
      oldest.meta = markedAfterEviction(oldest.meta)
    }
    this.compact()
  }

  /** The pane now shows image number `image`: what arrived before it, up to `seq`, must not be written over it. */
  setCovered(seq: number | undefined, image: number): void {
    for (const chunk of this.chunks) {
      if (chunk?.meta?.seq !== undefined && chunk.imagesBefore < image) {
        chunk.meta = { ...chunk.meta, coveredThroughSeq: seq }
      }
    }
  }

  /** Queries in evicted output, whose programs still wait for an answer. */
  takeEvictedQueries(): string[] {
    const queries = this.evictedQueries
    this.evictedQueries = []
    this.evictedQueryScan = EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE
    return queries
  }

  takeAll(): DeferredReattachLiveDataChunk[] {
    const retained: DeferredReattachLiveDataChunk[] = []
    for (let index = this.head; index < this.chunks.length; index += 1) {
      const chunk = this.chunks[index]
      if (chunk) {
        retained.push(chunk)
      }
    }
    this.reset()
    return retained
  }

  discard(): void {
    this.takeEvictedQueries()
    for (const chunk of this.takeAll()) {
      chunk.ackCredit?.()
    }
  }

  private get retainedChunkCount(): number {
    return this.chunks.length - this.head
  }

  private noteEvicted(data: string): void {
    const { queries, state } = scanTerminalReplyQuerySequences(
      data,
      this.evictedChars,
      this.evictedQueryScan
    )
    this.evictedChars += data.length
    this.evictedQueryScan = state
    this.evictedQueries.push(...queries.map((query) => query.data))
    this.evictedQueries.splice(0, this.evictedQueries.length - MAX_EVICTED_QUERIES)
  }

  private compact(): void {
    if (this.head < COMPACTION_MIN_HEAD || this.head * 2 < this.chunks.length) {
      return
    }
    this.chunks = this.chunks.slice(this.head)
    this.head = 0
  }

  private reset(): void {
    this.chunks = []
    this.head = 0
    this.retainedChars = 0
    this.streamGeneration = null
  }
}
