import { advanceWholeEscapeTail } from '#shared/terminal/protocol/escape/terminal-partial-escape-tail'
import { CoveredOutputSignals } from '#shared/terminal/output/terminal-covered-output-signals'
import type { TerminalDataListener } from './runtime-terminal-stream-consumers'

// Main loses all that a full queue drops; this is more than most floods, and short enough to read at once.
const MAX_CHARS = 512 * 1024
const BLOCK_CHARS = 32

/** How far a viewer has the output, or at least its signals. */
export type UnreadOutputReader = { settledSeq: number }

type Block = {
  startSeq: number
  seq: number
  data: string
  startsInEscape: boolean
  /** Rewritten output has no position for each character. */
  isRewritten: boolean
}

/** The output of one PTY from where its slowest viewer is, for what an image does not show of it. */
export class PtyUnreadOutput {
  /** The first one starts outside of any escape. */
  private blocks: Block[] = []
  private chars = 0
  private endsInEscape = false
  private numbering: number
  readonly readers = new Set<UnreadOutputReader>()

  /** @param openEscape the unfinished escape that the output up to `seq` ends in */
  constructor(
    openEscape: string,
    seq: number,
    private readonly currentNumbering: () => number
  ) {
    this.numbering = currentNumbering()
    this.startIn(openEscape, seq)
  }

  append: TerminalDataListener = (data, meta, escapeTail) => {
    if (typeof meta?.seq !== 'number') {
      return
    }
    const rawLength = meta.rawLength ?? data.length
    const startSeq = meta.seq - rawLength
    if (this.numbering !== this.currentNumbering()) {
      this.numbering = this.currentNumbering()
      this.startIn('', startSeq)
      for (const reader of this.readers) {
        reader.settledSeq = startSeq
      }
    }
    this.trim()
    this.blocks.push({
      startSeq,
      seq: meta.seq,
      data,
      startsInEscape: this.endsInEscape,
      isRewritten: meta.transformed === true || rawLength !== data.length
    })
    this.endsInEscape = escapeTail?.after !== ''
    this.chars += data.length + BLOCK_CHARS
    if (this.chars > MAX_CHARS) {
      this.trim()
    }
  }

  settle(reader: UnreadOutputReader, seq: number): void {
    if (seq > reader.settledSeq) {
      reader.settledSeq = seq
      this.trim()
    }
  }

  /** Reads what `reader` has yet to get. */
  readFor(reader: UnreadOutputReader): UnreadOutputScan {
    const scan = new UnreadOutputScan(this.blocks)
    scan.readTo(reader.settledSeq)
    return scan
  }

  release(reader: UnreadOutputReader): void {
    this.readers.delete(reader)
    this.trim()
  }

  private startIn(openEscape: string, seq: number): void {
    this.blocks = openEscape
      ? [{ startSeq: seq, seq, data: openEscape, startsInEscape: false, isRewritten: true }]
      : []
    this.chars = openEscape.length
    this.endsInEscape = openEscape !== ''
  }

  private trim(): void {
    const { blocks } = this
    const last = blocks.at(-1)
    let settledSeq = Infinity
    for (const reader of this.readers) {
      settledSeq = Math.min(settledSeq, reader.settledSeq)
    }
    if (!last || (settledSeq >= last.seq && !this.endsInEscape)) {
      this.startIn('', 0)
      return
    }
    // A viewer can stop inside an escape, so the text stays from where that one began.
    let count = 0
    let chars = this.chars
    for (let index = 0; index < blocks.length; index += 1) {
      const { startSeq, startsInEscape, data } = blocks[index]!
      if (startSeq > settledSeq && this.chars <= MAX_CHARS) {
        break
      }
      if (!startsInEscape) {
        count = index
        this.chars = chars
      }
      chars -= data.length + BLOCK_CHARS
    }
    blocks.splice(0, count)
    if (this.chars > MAX_CHARS) {
      // One endless escape: what follows it only needs to know that it is open.
      const scan = new UnreadOutputScan(blocks)
      scan.readTo(last.seq)
      this.startIn(scan.openEscape, last.seq)
    }
  }
}

class UnreadOutputScan {
  private scan = new CoveredOutputSignals()
  private textTail = ''
  private index = 0
  private readChars = 0

  constructor(private readonly blocks: readonly Block[]) {}

  /** The signals from where this stopped up to `seq`. */
  readTo(seq: number): string {
    let signals = ''
    for (; this.index < this.blocks.length; this.index += 1, this.readChars = 0) {
      const { startSeq, data, isRewritten, seq: endSeq } = this.blocks[this.index]!
      const isWhole = endSeq <= seq
      const end = isWhole ? data.length : isRewritten ? 0 : seq - startSeq
      if (this.readChars === 0 && end > 0 && this.isAfterGap()) {
        this.scan = new CoveredOutputSignals()
        this.textTail = ''
      }
      if (end > this.readChars) {
        const text = data.slice(this.readChars, end)
        signals += this.scan.read(text)
        this.textTail = advanceWholeEscapeTail(this.textTail, text)
        this.readChars = end
      }
      if (!isWhole) {
        break
      }
    }
    return signals
  }

  /** The unfinished escape at the place that this has read to. */
  get openEscape(): string {
    return this.scan.openSequence || this.textTail || this.scan.resumeSequence
  }

  private isAfterGap(): boolean {
    const before = this.blocks[this.index - 1]
    return before !== undefined && before.seq !== this.blocks[this.index]!.startSeq
  }
}

type UnreadOutputSource = {
  openEscape: string
  seq: number
  numbering: () => number
  subscribe: (listener: TerminalDataListener) => () => void
}

/** Kept only while a viewer reads it. */
export class PtyUnreadOutputs {
  private readonly outputs = new Map<string, { output: PtyUnreadOutput; unsubscribe: () => void }>()

  /** Call before the viewer subscribes to the output itself, so that this has each block first. */
  retain(
    ptyId: string,
    reader: UnreadOutputReader,
    source: UnreadOutputSource
  ): { output: PtyUnreadOutput; release: () => void } {
    let entry = this.outputs.get(ptyId)
    if (!entry) {
      const output = new PtyUnreadOutput(source.openEscape, source.seq, source.numbering)
      entry = { output, unsubscribe: source.subscribe(output.append) }
      this.outputs.set(ptyId, entry)
    }
    const { output, unsubscribe } = entry
    output.readers.add(reader)
    return {
      output,
      release: () => {
        output.release(reader)
        if (output.readers.size === 0 && this.outputs.get(ptyId)?.output === output) {
          this.outputs.delete(ptyId)
          unsubscribe()
        }
      }
    }
  }
}
