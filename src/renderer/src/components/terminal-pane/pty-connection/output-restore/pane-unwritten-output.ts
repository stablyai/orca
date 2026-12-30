import { openEscapeOf, UnreadTerminalOutput } from '#shared/terminal/output/unread-terminal-output'
import {
  CoveredOutputSignals,
  LEAVE_SEQUENCE
} from '#shared/terminal/output/terminal-covered-output-signals'
import { advanceWholeEscapeTail } from '#shared/terminal/protocol/escape/terminal-partial-escape-tail'
import {
  EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE,
  scanTerminalReplyQuerySequences
} from '#shared/terminal/protocol/queries/terminal-reply-query-scan'
import { isRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import { sliceFromCharacter } from '../../pty-transport/delivery/terminal-stream-position'
import { MAX_DEFERRED_REATTACH_LIVE_CHARS } from '../output/deferred-reattach-live-data-queue'
import type { PtyDataMeta } from '../../pty-transport/delivery/pty-dispatcher'

// eslint-disable-next-line no-control-regex -- terminal control sequences
const OSC_SEQUENCE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g
// eslint-disable-next-line no-control-regex -- terminal control sequences
const COLOR_SEQUENCE = /^\x1b\]0*(?:[45]|1\d|10[45]|11\d)(?!\d)/
const STATUS_REPORT_START = '\x1b]9999;'
/** No escape is this, so what comes next brings its own. */
const UNKNOWN_ESCAPE = '?'

export type CoveredOutputOptions = {
  /** The image that shows the output is about to be painted. */
  isPaint?: boolean
  /** The image came with the colors, which may be newer than those in the output. */
  hasColors?: boolean
  /** How far the output had arrived when the image did, and which of the images the host pushed it is. */
  arrivedSeq?: number
  image?: number
  /** Output that an image also shows, but that was queued for the terminal already. */
  discarded?: string
  /** What the image finds waiting; all that is held up unless given. */
  waiting?: readonly WaitingOutput[]
}

/** Output, or text in place of some, that an image or a restore holds up. */
export type WaitingOutput = {
  data: string
  seq?: number
  imagesBefore?: number
  meta?: PtyDataMeta
}

type DiscardedOutput = { data: string } & Pick<
  PtyDataMeta,
  'seq' | 'rawLength' | 'unstrippedData' | 'heldBefore'
>

/** The clipboard writes and the like. The pane's observers have seen the rest. */
function oscSignals(signals: string, hasColors: boolean): string[] {
  return (signals.match(OSC_SEQUENCE) ?? []).filter(
    (signal) => !hasColors || !COLOR_SEQUENCE.test(signal)
  )
}

/** Takes the signals out of text that a host sent in place of output. */
function takeStandInSignals(standIn: { data: string }): string[] {
  const { data } = standIn
  const signals = oscSignals(new CoveredOutputSignals().read(data), true)
  const taken = signals.filter((signal) => data.includes(signal))
  for (const signal of taken) {
    standIn.data = standIn.data.replace(signal, () => '')
  }
  return taken
}

/** What arrived for a pane and has not reached its terminal, and the escape that the terminal is in meanwhile. */
export class PaneUnwrittenOutput {
  private readonly reader = { settledSeq: 0 }
  private numbering = 0
  private readonly output = new UnreadTerminalOutput(
    '',
    0,
    () => this.numbering,
    MAX_DEFERRED_REATTACH_LIVE_CHARS
  )
  private ptyId: string | null = null
  private generation = 0
  /** Output whose queries had their answers, while some before it may still wait for them. */
  private answered: { startSeq: number; seq: number; joins: boolean }[] = []
  private writtenSeq = Infinity
  /** What the last text in place of output ends in; the reader before the pane cuts a long one. */
  private standInEscape = ''
  private nextImageEnd: { seq: number; escape: string } | null = null
  /** The unfinished escape that something else than the output left the terminal in; null behind output. */
  private terminalEscape: string | null = null
  arrivedSeq = 0

  constructor() {
    this.output.readers.add(this.reader)
  }

  get isRemote(): boolean {
    return isRemoteRuntimePtyId(this.ptyId)
  }

  /** No remote output up to here is for the terminal any more. */
  get settledSeq(): number {
    return this.isRemote ? this.reader.settledSeq : 0
  }

  noteStream(ptyId: string | null, generation: number): void {
    if (ptyId !== null && (ptyId !== this.ptyId || generation !== this.generation)) {
      this.ptyId = ptyId
      this.generation = generation
      this.terminalEscape = null
      this.restart()
    }
  }

  private restart(): void {
    this.numbering += 1
    this.arrivedSeq = -1
    this.answered = []
    this.writtenSeq = Infinity
    this.nextImageEnd = null
  }

  noteArrival(ptyId: string | null, generation: number, data: string, meta?: PtyDataMeta): void {
    if (ptyId === null || !meta) {
      return
    }
    if (meta.seq === undefined) {
      this.standInEscape = openEscapeOf(data)
      return
    }
    const raw = meta.unstrippedData ?? data
    const { seq, rawLength = raw.length } = meta
    const startSeq = seq - rawLength
    this.noteStream(ptyId, generation)
    if (startSeq < this.arrivedSeq) {
      this.restart()
    }
    const image = this.nextImageEnd
    if (startSeq !== this.arrivedSeq) {
      const { standInEscape } = this
      const isStandIn = meta.escapeBefore === advanceWholeEscapeTail('', standInEscape)
      const escape = isStandIn ? standInEscape : (meta.escapeBefore ?? '')
      // An image can leave out the string that its escape ends.
      const isShort = image?.seq !== startSeq || escape.endsWith(image.escape)
      this.output.noteEscapeAt(startSeq, isShort ? escape : image.escape)
    }
    this.arrivedSeq = seq
    this.output.append(raw, { seq, rawLength })
    if (image?.escape && startSeq < image.seq && image.seq < seq) {
      this.output.noteEscapeAt(image.seq, image.escape)
    }
  }

  /** The terminal got the output up to `seq`, or never will. */
  settle(seq: number | undefined): void {
    this.output.settle(this.reader, Math.min(seq ?? 0, this.arrivedSeq))
    if (this.answered.length > 0) {
      this.answered = this.answered.filter((range) => range.seq > this.reader.settledSeq)
    }
  }

  /** The terminal never gets the block up to `seq`. `waits` when it has yet to get some before that. */
  drop(seq: number | undefined, waits: boolean): void {
    if (waits && seq !== undefined) {
      this.output.skipBlock(seq)
    } else {
      this.settle(seq)
    }
  }

  /**
   * The part of a discarded chunk whose queries had no answers yet. They get them now; `joins` when that
   * includes one that began in the chunk before.
   */
  takeUnanswered(
    { data, seq, rawLength, unstrippedData = data, heldBefore = '' }: DiscardedOutput,
    joins = false
  ): string {
    if (seq === undefined) {
      return data
    }
    const startSeq = seq - (rawLength ?? unstrippedData.length)
    let from = Math.max(startSeq, this.reader.settledSeq)
    for (const range of this.answered) {
      if (range.startSeq <= from && from < range.seq) {
        from = range.seq
      }
    }
    const before = this.answered.find((range) => joins && range.joins && range.seq === from)
    if (before) {
      before.seq = seq
    } else if (from < seq) {
      // Whole, it starts with what was kept back of the output before.
      const heldChars = from === startSeq ? heldBefore.length : 0
      this.answered.push({ startSeq: from - heldChars, seq, joins })
      this.answered.sort((left, right) => left.startSeq - right.startSeq)
    }
    return from > startSeq ? sliceFromCharacter(unstrippedData, from - startSeq) : data
  }

  /** What an image that ends at `seq` does not show of the output up to there. It is settled from now on. */
  takeCovered(
    seq: number | undefined,
    { isPaint, hasColors = false, arrivedSeq = Infinity, discarded = '' }: CoveredOutputOptions,
    waiting: readonly WaitingOutput[] = []
  ): { text: string; queries: string[] } {
    const { isRemote } = this
    const endSeq = Math.min(seq ?? 0, arrivedSeq, this.arrivedSeq)
    const signals = oscSignals(new CoveredOutputSignals().read(discarded), true)
    const queries: string[] = []
    // What the host sent in place of output goes out in the order it came.
    for (const chunk of waiting) {
      const chunkSeq = chunk.seq ?? chunk.meta?.seq
      if (chunkSeq === undefined) {
        signals.push(...takeStandInSignals(chunk))
      } else if (chunkSeq <= endSeq) {
        this.readCovered(chunkSeq, hasColors, signals, queries)
      } else {
        break
      }
    }
    this.readCovered(endSeq, hasColors, signals, queries)
    const leaves = isRemote && isPaint && this.terminalEscape !== ''
    if (isPaint || signals.length > 0) {
      this.terminalEscape = ''
    }
    return {
      text: signals.length > 0 || leaves ? LEAVE_SEQUENCE + signals.join('') : '',
      queries
    }
  }

  private readCovered(
    endSeq: number,
    hasColors: boolean,
    signals: string[],
    queries: string[]
  ): void {
    if (endSeq <= this.reader.settledSeq) {
      return
    }
    const scan = this.output.readFor(this.reader)
    let covered = ''
    const settledChars = scan.text.length
    const charsAt = new Map<number, number>()
    const borders = this.answered.flatMap(({ startSeq, seq }) => [startSeq, seq])
    for (const border of borders.sort((left, right) => left - right)) {
      covered += scan.readTo(Math.min(border, endSeq))
      charsAt.set(border, scan.text.length)
    }
    const answered = this.answered.map((range) => ({
      from: range.startSeq < this.reader.settledSeq ? 0 : charsAt.get(range.startSeq)!,
      to: charsAt.get(range.seq)!
    }))
    covered += scan.readTo(endSeq)
    if (this.isRemote) {
      signals.push(...oscSignals(covered, hasColors))
    }
    const found = scanTerminalReplyQuerySequences(
      scan.text,
      0,
      EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE
    ).queries
    for (const query of found) {
      const isSettled = query.endSeq <= settledChars
      if (
        !isSettled &&
        !answered.some(({ from, to }) => from <= query.startSeq && query.endSeq <= to)
      ) {
        queries.push(query.data)
      }
    }
    this.settle(endSeq)
  }

  /** What the output up to `seq` ends in, by an image that ends there; older hosts do not always tell. */
  noteImageEnd(seq: number | undefined, escape: string | undefined): void {
    if (seq === undefined || escape === undefined) {
      return
    }
    this.nextImageEnd = { seq, escape }
    if (escape && this.arrivedSeq > seq) {
      this.output.noteEscapeAt(seq, escape)
    }
  }

  /** Returns the escape that must still be written behind the image. With a position, the output itself needs it. */
  notePainted(seq: number | undefined, escape: string | undefined): string {
    if (seq === undefined) {
      this.terminalEscape = null
      return escape ?? ''
    }
    this.noteImageEnd(seq, escape)
    return ''
  }

  /** Something that the program did not send left the terminal outside of any escape. */
  noteLeftEscape(): void {
    this.terminalEscape = ''
  }

  /** What `data` needs before it in the terminal, which gets it now. */
  continueWith(
    data: string,
    delivered: Pick<PtyDataMeta, 'seq' | 'rawLength' | 'heldBefore' | 'isCut'> & { data: string }
  ): string {
    const { seq, isCut, heldBefore = '' } = delivered
    if (seq === undefined) {
      const isInEscape = Boolean(this.terminalEscape)
      this.terminalEscape = this.terminalEscape === null ? null : openEscapeOf(data)
      return isInEscape ? LEAVE_SEQUENCE : ''
    }
    const isWhole = data === delivered.data
    const startSeq = seq - (isWhole ? (delivered.rawLength ?? data.length) : data.length)
    if (!data) {
      this.settle(seq)
      return ''
    }
    if (this.terminalEscape === null && startSeq > this.writtenSeq) {
      // The pane dropped what is between the two.
      this.terminalEscape = this.escapeAt(this.writtenSeq) && UNKNOWN_ESCAPE
    }
    this.writtenSeq = seq
    const { terminalEscape } = this
    let escape = ''
    if (terminalEscape !== null) {
      escape = this.escapeAt(startSeq)
      if (!isCut && heldBefore.startsWith(STATUS_REPORT_START)) {
        escape = ''
      } else if (!isCut && escape.endsWith(heldBefore)) {
        escape = escape.slice(0, escape.length - heldBefore.length)
      }
      // Output from the middle of a block can hold back other text than the reader did.
      this.terminalEscape = isCut ? openEscapeOf(escape + data) : null
    }
    this.settle(seq)
    return escape === (terminalEscape ?? '') ? '' : (terminalEscape && LEAVE_SEQUENCE) + escape
  }

  private escapeAt(seq: number): string {
    const scan = this.output.readFor(this.reader)
    scan.readTo(seq)
    return scan.openEscape
  }
}
