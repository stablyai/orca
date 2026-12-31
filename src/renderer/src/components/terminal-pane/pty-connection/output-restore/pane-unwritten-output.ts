import { openEscapeOf, UnreadTerminalOutput } from '#shared/terminal/output/unread-terminal-output'
import {
  CoveredOutputSignals,
  LEAVE_SEQUENCE
} from '#shared/terminal/output/terminal-covered-output-signals'
import { advanceWholeEscapeTail } from '#shared/terminal/protocol/escape/terminal-partial-escape-tail'
import {
  EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE,
  scanTerminalReplyQuerySequences,
  type TerminalReplyQuerySequence
} from '#shared/terminal/protocol/queries/terminal-reply-query-scan'
import { isRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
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
  arrivedSeq?: number
  imagesBefore?: number
  meta?: PtyDataMeta
}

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
  /** The queries in output that still waits, in order. Whoever takes one answers it. */
  private queries: TerminalReplyQuerySequence[] = []
  private queryScan = EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE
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

  /** An image that the host sends later starts after it, and output in between can be missing. */
  forgetStandIn(): void {
    this.standInEscape = ''
  }

  private restart(): void {
    this.numbering += 1
    this.arrivedSeq = -1
    this.queries = []
    this.queryScan = EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE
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
      if (this.writtenSeq === this.arrivedSeq) {
        // The log forgets the escape that the terminal is in once it starts anew.
        this.noteUnwritten(startSeq)
      }
      const { standInEscape } = this
      const isStandIn = meta.escapeBefore === advanceWholeEscapeTail('', standInEscape)
      const escape = isStandIn ? standInEscape : (meta.escapeBefore ?? '')
      // An image can leave out the string that its escape ends.
      const isShort = image?.seq !== startSeq || escape.endsWith(image.escape)
      const openEscape = isShort ? escape : image.escape
      this.output.noteEscapeAt(startSeq, openEscape)
      this.queryScan = { pending: openEscape, pendingStartSeq: startSeq - openEscape.length }
    }
    // Only the block behind the stand-in continues it. Later ones can carry the same shortened escape.
    this.standInEscape = ''
    this.arrivedSeq = seq
    this.output.append(raw, { seq, rawLength })
    const { queries, state } = scanTerminalReplyQuerySequences(raw, startSeq, this.queryScan)
    this.queries.push(...queries)
    this.queryScan = state
    if (image?.escape && startSeq < image.seq && image.seq <= seq) {
      this.output.noteEscapeAt(image.seq, image.escape)
    }
  }

  /** The terminal got the output up to `seq`, or never will. */
  settle(seq: number | undefined): void {
    this.noteUnwritten(seq ?? 0)
    this.output.settle(this.reader, Math.min(seq ?? 0, this.arrivedSeq))
    this.takeQueries(this.reader.settledSeq)
  }

  /** The pane is done with the block up to `seq`, which does not wait. `waits` when some before it does. */
  finish(seq: number, rawLength: number, waits: boolean): void {
    this.takeQueries(seq, seq - rawLength)
    if (waits) {
      this.output.skipBlock(seq)
    } else {
      this.settle(seq)
    }
  }

  /** The queries that end up to `seq`, or that part of them, which nobody answers from now on but the caller. */
  takeQueries(
    seq: number,
    afterSeq = -1,
    isTaken: (query: TerminalReplyQuerySequence) => boolean = () => true
  ): string[] {
    const taken: string[] = []
    this.queries = this.queries.filter((query) => {
      if (query.endSeq <= afterSeq || query.endSeq > seq || !isTaken(query)) {
        return true
      }
      taken.push(query.data)
      return false
    })
    return taken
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
    const queries = this.takeQueries(endSeq)
    // What the host sent in place of output goes out in the order it came.
    for (const chunk of waiting) {
      const chunkSeq = chunk.seq ?? chunk.meta?.seq
      if (chunkSeq === undefined) {
        // The pane can have dropped output from before it.
        this.readCovered(
          Math.min(endSeq, (chunk.meta ?? chunk).arrivedSeq ?? 0),
          hasColors,
          signals
        )
        signals.push(...takeStandInSignals(chunk))
      } else if (chunkSeq <= endSeq) {
        this.readCovered(chunkSeq, hasColors, signals)
      } else {
        break
      }
    }
    this.readCovered(endSeq, hasColors, signals)
    const leaves = isRemote && isPaint && this.terminalEscape !== ''
    if (isPaint || signals.length > 0) {
      this.terminalEscape = ''
    }
    return {
      text: signals.length > 0 || leaves ? LEAVE_SEQUENCE + signals.join('') : '',
      queries
    }
  }

  private readCovered(endSeq: number, hasColors: boolean, signals: string[]): void {
    if (endSeq > this.reader.settledSeq) {
      const covered = this.output.readFor(this.reader).readTo(endSeq)
      if (this.isRemote) {
        signals.push(...oscSignals(covered, hasColors))
      }
      this.settle(endSeq)
    }
  }

  /** What the output up to `seq` ends in, by an image that ends there; older hosts do not always tell. */
  noteImageEnd(seq: number | undefined, escape: string | undefined): void {
    if (seq === undefined || escape === undefined) {
      return
    }
    this.nextImageEnd = { seq, escape }
    if (escape && this.arrivedSeq >= seq) {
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

  /** What text that the program did not send needs before it, or it would end an unfinished string. */
  leaveEscape(): string {
    const escape = this.terminalEscape ?? this.escapeAt(Math.min(this.writtenSeq, this.arrivedSeq))
    this.noteLeftEscape()
    return escape && LEAVE_SEQUENCE
  }

  /** What `data` needs before it in the terminal, which gets it now. */
  continueWith(
    data: string,
    delivered: Pick<PtyDataMeta, 'seq' | 'rawLength' | 'heldBefore' | 'isCut'> & { data: string }
  ): string {
    const { seq, isCut, heldBefore = '' } = delivered
    if (seq === undefined) {
      const wasBehindOutput = this.terminalEscape === null
      const leave = this.leaveEscape()
      this.terminalEscape = wasBehindOutput && !leave ? null : openEscapeOf(data)
      return leave
    }
    const isWhole = data === delivered.data
    const startSeq = seq - (isWhole ? (delivered.rawLength ?? data.length) : data.length)
    if (!data) {
      this.settle(seq)
      return ''
    }
    this.noteUnwritten(startSeq)
    this.writtenSeq = seq
    const { terminalEscape } = this
    let escape = ''
    if (terminalEscape !== null) {
      // A block that an image shows in part goes out whole.
      escape =
        startSeq < this.reader.settledSeq
          ? this.output.openEscapeAt(startSeq)
          : this.escapeAt(startSeq)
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

  /** The pane dropped what is between what it wrote last and `seq`. */
  private noteUnwritten(seq: number): void {
    if (this.terminalEscape === null && seq > this.writtenSeq) {
      this.terminalEscape = this.escapeAt(this.writtenSeq) && UNKNOWN_ESCAPE
    }
  }

  private escapeAt(seq: number): string {
    const scan = this.output.readFor(this.reader)
    scan.readTo(seq)
    return scan.openEscape
  }
}
