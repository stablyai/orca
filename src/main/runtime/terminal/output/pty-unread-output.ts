import { advanceWholeEscapeTail } from '#shared/terminal/protocol/escape/terminal-partial-escape-tail'
import { CoveredOutputSignals } from '#shared/terminal/output/terminal-covered-output-signals'
import type { TerminalDataListener } from './runtime-terminal-stream-consumers'

// More than a viewer queues, so wherever an image cuts the queue the text is still here.
const MAX_TEXT_CHARS = 512 * 1024
const MAX_SIGNAL_CHARS = 64 * 1024
const ENTRY_CHARS = 32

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
  private blocks: Block[] = []
  private textChars = 0
  /** All that is left of the text before `blocks`, once there was too much. */
  private signals: { seq: number; text: string }[] = []
  private signalChars = 0
  /** Has read what came before `blocks`. */
  private scan: CoveredOutputSignals
  private endsInEscape: boolean
  private numbering: number
  readonly readers = new Set<UnreadOutputReader>()

  /** @param openEscape the unfinished escape that the output so far ends in */
  constructor(
    private openEscape: string,
    private readonly currentNumbering: () => number
  ) {
    this.scan = new CoveredOutputSignals(openEscape)
    this.endsInEscape = openEscape !== ''
    this.numbering = currentNumbering()
  }

  append: TerminalDataListener = (data, meta, escapeTail) => {
    if (typeof meta?.seq !== 'number') {
      return
    }
    const rawLength = meta.rawLength ?? data.length
    const startSeq = meta.seq - rawLength
    if (this.numbering !== this.currentNumbering()) {
      this.numbering = this.currentNumbering()
      this.clear()
      for (const reader of this.readers) {
        reader.settledSeq = startSeq
      }
    }
    this.trim()
    this.blocks.push({
      startSeq,
      seq: meta.seq,
      data,
      startsInEscape: escapeTail?.before !== '',
      isRewritten: meta.transformed === true || rawLength !== data.length
    })
    this.endsInEscape = escapeTail?.after !== ''
    this.textChars += data.length
    while (this.textChars > MAX_TEXT_CHARS) {
      this.keepOnlySignalsOfFirstBlock()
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
    const scan = new UnreadOutputScan(this.scan.fork(), this.openEscape, this.signals, this.blocks)
    scan.readTo(reader.settledSeq)
    return scan
  }

  release(reader: UnreadOutputReader): void {
    this.readers.delete(reader)
    this.trim()
  }

  private clear(): void {
    this.blocks = []
    this.textChars = 0
    this.signals = []
    this.signalChars = 0
    this.restartScan()
  }

  private trim(): void {
    let settledSeq = Infinity
    for (const reader of this.readers) {
      settledSeq = Math.min(settledSeq, reader.settledSeq)
    }
    const { blocks } = this
    if (!this.endsInEscape && settledSeq >= (blocks.at(-1)?.seq ?? 0)) {
      if (blocks.length > 0 || this.signals.length > 0) {
        this.clear()
      }
      return
    }
    // A viewer can stop inside an escape, so the text stays from where that one began.
    let count = 0
    for (
      let index = 1;
      index < blocks.length && blocks[index]!.startSeq <= settledSeq;
      index += 1
    ) {
      count = blocks[index]!.startsInEscape ? count : index
    }
    if (count > 0) {
      for (const block of blocks.splice(0, count)) {
        this.textChars -= block.data.length
      }
      this.restartScan()
    }
    while (this.signals[0] && this.signals[0].seq <= settledSeq) {
      this.dropFirstSignals()
    }
  }

  private keepOnlySignalsOfFirstBlock(): void {
    const block = this.blocks.shift()!
    this.textChars -= block.data.length
    this.openEscape = ''
    const cuts = block.isRewritten
      ? []
      : [...this.readers]
          .map(({ settledSeq }) => settledSeq - block.startSeq)
          .filter((cut) => cut > 0 && cut < block.data.length)
          .sort((a, b) => a - b)
    let start = 0
    for (const end of [...cuts, block.data.length]) {
      const text = this.scan.read(block.data.slice(start, end))
      if (text) {
        this.signals.push({
          seq: end === block.data.length ? block.seq : block.startSeq + end,
          text
        })
        this.signalChars += text.length + ENTRY_CHARS
      }
      start = end
    }
    if (this.blocks[0] && this.blocks[0].startSeq !== block.seq) {
      this.restartScan()
    }
    while (this.signalChars > MAX_SIGNAL_CHARS) {
      this.dropFirstSignals()
    }
  }

  private restartScan(): void {
    this.scan = new CoveredOutputSignals()
    this.openEscape = ''
  }

  private dropFirstSignals(): void {
    this.signalChars -= this.signals.shift()!.text.length + ENTRY_CHARS
  }
}

class UnreadOutputScan {
  private blockIndex = 0
  private signalIndex = 0
  private readChars = 0

  constructor(
    private scan: CoveredOutputSignals,
    private textTail: string,
    private readonly signals: readonly { seq: number; text: string }[],
    private readonly blocks: readonly Block[]
  ) {}

  /** The signals from where this stopped up to `seq`. */
  readTo(seq: number): string {
    let signals = ''
    for (; (this.signals[this.signalIndex]?.seq ?? Infinity) <= seq; this.signalIndex += 1) {
      signals += this.signals[this.signalIndex]!.text
    }
    for (; this.blockIndex < this.blocks.length; this.blockIndex += 1, this.readChars = 0) {
      const { startSeq, data, isRewritten, seq: endSeq } = this.blocks[this.blockIndex]!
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
    const before = this.blocks[this.blockIndex - 1]
    return before !== undefined && before.seq !== this.blocks[this.blockIndex]!.startSeq
  }
}

type UnreadOutputSource = {
  openEscape: string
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
      const output = new PtyUnreadOutput(source.openEscape, source.numbering)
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
