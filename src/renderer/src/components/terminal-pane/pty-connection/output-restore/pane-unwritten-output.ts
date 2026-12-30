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
import type { PtyDataMeta } from '../../pty-transport/delivery/pty-dispatcher'

// eslint-disable-next-line no-control-regex -- terminal control sequences
const OSC_SEQUENCE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g
// eslint-disable-next-line no-control-regex -- terminal control sequences
const COLOR_SEQUENCE = /^\x1b\]0*(?:[45]|1\d|10[45]|11\d)(?!\d)/
const STATUS_REPORT_START = '\x1b]9999;'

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
}

/** Output, or text in place of some, that an image or a restore holds up. */
export type WaitingOutput = { data: string; seq?: number; meta?: PtyDataMeta }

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
  private readonly output = new UnreadTerminalOutput('', 0, () => this.numbering)
  private ptyId: string | null = null
  private generation = 0
  private answeredSeq = 0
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
    this.answeredSeq = 0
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
    if (startSeq !== this.arrivedSeq) {
      const image = this.nextImageEnd
      const { standInEscape } = this
      const isStandIn = meta.escapeBefore === advanceWholeEscapeTail('', standInEscape)
      const escape = isStandIn ? standInEscape : (meta.escapeBefore ?? '')
      this.output.noteEscapeAt(startSeq, image?.seq === startSeq ? image.escape : escape)
    }
    this.arrivedSeq = seq
    this.output.append(raw, { seq, rawLength })
  }

  /** The terminal got the output up to `seq`, or never will. */
  settle(seq: number | undefined): void {
    this.output.settle(this.reader, Math.min(seq ?? 0, this.arrivedSeq))
  }

  /** The terminal never gets the output that arrived last. `waits` when it has yet to get some before that. */
  drop(seq: number | undefined, waits: boolean): void {
    if (waits && seq !== undefined) {
      this.output.skipLast()
    } else {
      this.settle(seq)
    }
  }

  /** The queries up to `seq` had their answers. */
  noteAnswered(seq: number | undefined): void {
    this.answeredSeq = Math.max(this.answeredSeq, seq ?? 0)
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
    if (isRemote && (isPaint || signals.length > 0)) {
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
    let covered = scan.readTo(Math.min(this.answeredSeq, endSeq))
    const answeredChars = scan.text.length
    covered += scan.readTo(endSeq)
    if (this.isRemote) {
      signals.push(...oscSignals(covered, hasColors))
    }
    const found = scanTerminalReplyQuerySequences(
      scan.text,
      0,
      EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE
    ).queries
    queries.push(...found.filter((query) => query.endSeq > answeredChars).map(({ data }) => data))
    this.settle(endSeq)
  }

  /** Returns the escape that must still be written behind the image. With a position, the output itself needs it. */
  notePainted(seq: number | undefined, escape: string | undefined): string {
    if (seq === undefined || !this.isRemote) {
      this.terminalEscape = null
      return escape ?? ''
    }
    this.nextImageEnd = escape === undefined ? null : { seq, escape }
    if (escape && this.arrivedSeq > seq) {
      this.output.noteEscapeAt(seq, escape)
    }
    return ''
  }

  /** Something that the program did not send left the terminal outside of any escape. */
  noteLeftEscape(): void {
    if (this.isRemote) {
      this.terminalEscape = ''
    }
  }

  /** What `data` needs before it in the terminal, which gets it now. */
  continueWith(
    data: string,
    delivered: Pick<PtyDataMeta, 'seq' | 'rawLength' | 'heldBefore' | 'isCut'> & { data: string }
  ): string {
    const { terminalEscape } = this
    const { seq, isCut, heldBefore = '' } = delivered
    if (seq === undefined) {
      if (terminalEscape === null) {
        return ''
      }
      this.terminalEscape = openEscapeOf(data)
      return terminalEscape && LEAVE_SEQUENCE
    }
    const isWhole = data === delivered.data
    const startSeq = seq - (isWhole ? (delivered.rawLength ?? data.length) : data.length)
    let escape = ''
    if (terminalEscape !== null && data) {
      const scan = this.output.readFor(this.reader)
      scan.readTo(startSeq)
      escape = scan.openEscape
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
}
