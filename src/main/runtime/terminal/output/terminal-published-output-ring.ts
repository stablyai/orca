import type { TerminalDataListener, PublishedEscapeTail } from './runtime-terminal-stream-consumers'

type TerminalSize = { cols: number; rows: number } | null

export type PublishedTerminalOutput = {
  data: string
  /** PTY output seq after this chunk. */
  seq: number
  rawLength: number
  transformed: boolean
  /** Set when this chunk changed the working directory. */
  cwd?: string
}

/** A seq a client's screen shows, with the coverage epoch and grid it was reached under. */
export type PublishedOutputPoint = { seq: number; epoch: number; size: TerminalSize }

const RING_MAX_UNITS = 64 * 1024
const RING_MAX_CHUNKS = 2048

// Global so a ring recreated for the same PTY never repeats an epoch a stale ledger recorded.
let nextCoverageEpoch = 1

/** The PTY output already published to stream subscribers, so a phone can resume from what it received. */
export class TerminalPublishedOutputRing {
  /** Changes whenever coverage restarts; output recorded under an older epoch can't be resumed from. */
  epoch = 0
  private lastTail: PublishedEscapeTail | undefined
  private lastStart = 0
  private escFreeStart = 0
  private escFreeEnd = 0

  private chunks: ((PublishedTerminalOutput & { size: TerminalSize }) | undefined)[] = []
  // Chunks before `head` are dropped; compacting only once they are half the array keeps append O(1).
  private head = 0
  private units = 0
  private startSeq = 0
  private endSeq = 0

  constructor(
    seq: number,
    /** The PTY's grid now. */
    readonly currentSize: () => TerminalSize
  ) {
    this.resetCoverage(seq)
  }

  append(chunk: PublishedTerminalOutput, escapeTail?: PublishedEscapeTail): void {
    // Output after output that never reached subscribers can't be stitched onto what a client shows.
    if (chunk.seq - chunk.rawLength !== this.endSeq) {
      this.resetCoverage(chunk.seq - chunk.rawLength)
    }
    const entry: PublishedTerminalOutput & { size: TerminalSize } = {
      data: chunk.data,
      seq: chunk.seq,
      rawLength: chunk.rawLength,
      transformed: chunk.transformed,
      size: this.currentSize()
    }
    if (chunk.cwd !== undefined) {
      entry.cwd = chunk.cwd
    }
    this.chunks.push(entry)
    this.units += chunk.data.length
    this.endSeq = chunk.seq
    this.lastTail = escapeTail
    this.lastStart = chunk.seq - chunk.rawLength
    if (escapeTail?.beforeEsc && !chunk.transformed && chunk.data.length === chunk.rawLength) {
      if (this.escFreeEnd !== this.lastStart) {
        this.escFreeStart = this.lastStart
      }
      this.escFreeEnd = this.lastStart + escapeTail.beforeEsc
    }
    let head = this.head
    while (
      (this.units > RING_MAX_UNITS || this.chunks.length - head > RING_MAX_CHUNKS) &&
      head < this.chunks.length
    ) {
      const evicted = this.chunks[head]!
      this.units -= evicted.data.length
      this.startSeq = evicted.seq
      this.chunks[head] = undefined
      head += 1
    }
    if (head === this.head) {
      return
    }
    this.head = head
    if (head * 2 >= this.chunks.length) {
      this.chunks = this.chunks.slice(head)
      this.head = 0
    }
  }

  resetCoverage(seq = this.endSeq): void {
    this.epoch = nextCoverageEpoch++
    this.lastTail = undefined
    this.escFreeStart = seq
    this.escFreeEnd = seq
    this.chunks = []
    this.head = 0
    this.units = 0
    this.startSeq = seq
    this.endSeq = seq
  }

  hasNoEsc(start: number, end: number): boolean {
    return this.escFreeStart <= start && end <= this.escFreeEnd
  }

  scannedTail(seq: number, length: number): PublishedEscapeTail | undefined {
    if (seq !== this.endSeq || !this.lastTail) {
      return undefined
    }
    // A ground suffix also covers a batch. An ESC restarts the parser regardless of its earlier state.
    return seq - length === this.lastStart ||
      (!this.lastTail.after && seq - length < this.lastStart)
      ? this.lastTail
      : undefined
  }

  covers(point: PublishedOutputPoint): boolean {
    return point.epoch === this.epoch && point.seq >= this.startSeq
  }

  /** The point a client reaches by receiving output through `seq`: the grid that output was written for. */
  pointAt(seq: number): PublishedOutputPoint | null {
    if (seq < this.startSeq) {
      return null
    }
    for (let index = this.chunks.length - 1; index >= this.head; index -= 1) {
      const chunk = this.chunks[index]!
      if (chunk.seq - chunk.rawLength < seq) {
        if (seq <= chunk.seq) {
          return { seq, epoch: this.epoch, size: chunk.size }
        }
        break
      }
    }
    return { seq, epoch: this.epoch, size: this.currentSize() }
  }

  /** Output published after `point`, or null unless the ring holds all of it, written for the grid the client shows. */
  readAfter(point: PublishedOutputPoint, currentSeq: number): PublishedTerminalOutput[] | null {
    const size = this.currentSize()
    if (
      !this.covers(point) ||
      point.seq > this.endSeq ||
      currentSeq !== this.endSeq ||
      !sameSize(point.size, size)
    ) {
      return null
    }
    const gap: PublishedTerminalOutput[] = []
    for (let index = this.head; index < this.chunks.length; index += 1) {
      const entry = this.chunks[index]!
      if (entry.seq <= point.seq) {
        continue
      }
      const { size: chunkSize, ...chunk } = entry
      // Output written for another grid replays wrong on this one.
      if (!sameSize(chunkSize, size)) {
        return null
      }
      const chunkStartSeq = chunk.seq - chunk.rawLength
      if (chunkStartSeq >= point.seq) {
        gap.push(chunk)
        continue
      }
      // A transformed chunk's text has no per-seq offsets to cut at.
      if (chunk.transformed || chunk.rawLength !== chunk.data.length) {
        return null
      }
      const offset = point.seq - chunkStartSeq
      gap.push({ ...chunk, data: chunk.data.slice(offset), rawLength: chunk.rawLength - offset })
    }
    return gap
  }
}

function sameSize(a: TerminalSize, b: TerminalSize): boolean {
  return a?.cols === b?.cols && a?.rows === b?.rows
}

type PublishedOutputSource = {
  seq: number
  size: () => TerminalSize
  /** Delivers each chunk as stream subscribers see it. */
  subscribe: (listener: TerminalDataListener) => () => void
}

/** Rings exist only while a phone stream, or a stream it may resume, holds one, so desktop-only PTYs pay nothing. */
export class TerminalPublishedOutputRings {
  private readonly rings = new Map<
    string,
    { ring: TerminalPublishedOutputRing; holders: number; unsubscribe: () => void }
  >()

  get(ptyId: string): TerminalPublishedOutputRing | undefined {
    return this.rings.get(ptyId)?.ring
  }

  retain(
    ptyId: string,
    source: PublishedOutputSource
  ): { ring: TerminalPublishedOutputRing; release: () => void } {
    let entry = this.rings.get(ptyId)
    if (!entry) {
      const ring = new TerminalPublishedOutputRing(source.seq, source.size)
      const unsubscribe = source.subscribe((data, meta, escapeTail) => {
        if (typeof meta?.seq !== 'number') {
          ring.resetCoverage()
          return
        }
        const chunk: PublishedTerminalOutput = {
          data,
          seq: meta.seq,
          rawLength: meta.rawLength ?? data.length,
          transformed: meta.transformed === true
        }
        if (meta.cwd !== undefined) {
          chunk.cwd = meta.cwd
        }
        ring.append(chunk, escapeTail)
      })
      entry = { ring, holders: 0, unsubscribe }
      this.rings.set(ptyId, entry)
    }
    entry.holders += 1
    const held = entry
    let released = false
    return {
      ring: held.ring,
      release: () => {
        if (released) {
          return
        }
        released = true
        held.holders -= 1
        if (held.holders === 0) {
          this.rings.delete(ptyId)
          held.unsubscribe()
        }
      }
    }
  }
}
