import {
  fitsTerminalOutputFrameByLength,
  iterateTerminalOutputFrameChunks,
  type TerminalOutputFrameChunk,
  type TerminalOutputMeta
} from '../../terminal/terminal-output-frame-chunks'
import { compactResumeQueryPrefix } from '#shared/terminal/protocol/queries/terminal-reply-query-scan'
import { ownRetainedString } from '#shared/text/own-retained-string'
import { MAX_APPEARANCE_OSC_BODY_CHARS } from '#shared/terminal/protocol/queries/terminal-osc-appearance-query'
import {
  advanceTerminalEscapeBoundary,
  mayBeCappedPartialEscapeTail
} from '#shared/terminal/protocol/escape/terminal-partial-escape-tail'
import {
  TerminalStreamOpcode,
  encodeTerminalStreamText
} from '#shared/terminal/stream/terminal-stream-protocol'
import type {
  PublishedOutputPoint,
  PublishedTerminalOutput,
  TerminalPublishedOutputRing
} from '../../../terminal/output/terminal-published-output-ring'

export type TerminalResumeGap = {
  seq: number
  /** Unfinished escape immediately before output, after any continuation. */
  before: string
  output: PublishedTerminalOutput[]
  continuation?: string
}

// Receipts in one unfinished escape share its fragments. Never copy a growing prefix per frame.
type Pending = { previous?: Pending; text: string; length: number; state?: string }

function prefix(pending: Pending | undefined): string {
  if (!pending?.previous) {
    return pending?.text ?? ''
  }
  const parts: string[] = []
  while (pending) {
    parts.push(pending.text)
    pending = pending.previous
  }
  return parts.toReversed().join('')
}

const C1_OR_BOM = /[\x80-\x9f\uFEFF]/
const C1 = /[\x80-\x9f]/

// The phone holds the actual bytes. Suppressing a historical copy needs only its command ID.
const CLIPBOARD: Pending = { state: '\x1b]', text: '\x1b]52;', length: 5 }

// Only the first semicolon completes the OSC id. Check each earlier fragment at most once.
function opensClipboard(pending: Pending | undefined, text: string): boolean {
  const end = text.indexOf(';')
  if (end === -1) {
    return false
  }
  for (let part = pending; part; part = part.previous) {
    if (part.text.includes(';')) {
      return false
    }
  }
  return compactResumeQueryPrefix(prefix(pending) + text.slice(0, end + 1)) === CLIPBOARD.text
}

function advance(pending: Pending | undefined, text: string, ascii: boolean): Pending | undefined {
  if (!pending && ascii && !text.includes('\x1b')) {
    return undefined
  }
  let start = text.lastIndexOf('\x1b')
  if (!ascii && C1.test(start < 0 ? text : text.slice(start))) {
    // Normalize the last C1 restart to its ESC form for the shared boundary tracker.
    for (let i = text.length - 1; i > start; i--) {
      const code = text.charCodeAt(i)
      if (code >= 0x80 && code <= 0x9f) {
        text = `\x1b${String.fromCharCode(code - 0x40)}${text.slice(i + 1)}`
        start = 0
        break
      }
    }
  }
  if (start !== -1) {
    text = text.slice(start)
    pending = undefined
  } else if (!pending) {
    return undefined
  }
  if (!ascii && text.includes('\uFEFF')) {
    text = text.replaceAll('\uFEFF', '')
  }
  if (!text) {
    return pending
  }
  if (pending === CLIPBOARD || (!pending && text.startsWith(CLIPBOARD.text))) {
    return text.includes('\x07') || text.includes('\x18') || text.includes('\x1a')
      ? undefined
      : CLIPBOARD
  }
  const previous = pending ? (pending.state ?? advanceTerminalEscapeBoundary('', pending.text)) : ''
  const state = advanceTerminalEscapeBoundary(previous, text)
  if (!state) {
    return undefined
  }
  if (state === '\x1b') {
    return { text: state, length: 1, state }
  }
  if (state === CLIPBOARD.state && opensClipboard(pending, text)) {
    return CLIPBOARD
  }
  const length = (pending?.length ?? 0) + text.length
  if (length > MAX_APPEARANCE_OSC_BODY_CHARS + 16) {
    const compact = ownRetainedString(compactResumeQueryPrefix(prefix(pending) + text))
    return { text: compact, length: compact.length, state }
  }
  return { previous: pending, text: ownRetainedString(text), length, state }
}

// Points the ring no longer covers are dropped first; this only bounds a flood of tiny frames.
const MAX_RESUME_POINTS = 4096

type ResumePoint = PublishedOutputPoint & {
  units: number
  pending?: Pending
  continuation?: string
}

/** Maps Output units sent on one stream to the PTY output seq the client's screen then shows. */
export class TerminalStreamResumeLedger {
  private units = 0
  private pending: Pending | undefined
  // The seq the client shows after everything sent so far; null once that can't be known.
  private shownSeq: number | null = null
  // The ring coverage the client's screen was drawn from; a reset (clear, respawn) leaves older text on it.
  private epoch: number | null = null
  private points: (ResumePoint | undefined)[] = []
  // Points before `head` are dropped; compacting only once they are half the array keeps each add O(1).
  private head = 0

  constructor(
    readonly ptyId: string,
    private readonly ring: TerminalPublishedOutputRing
  ) {}

  /** The screen plus any pending continuation accounts for output through `seq`. */
  anchor(seq: number | undefined, before = '', continuation?: string): void {
    this.pending = before ? advance(undefined, before, false) : undefined
    this.shownSeq = seq ?? null
    this.epoch = this.ring.epoch
    if (typeof seq === 'number') {
      // A snapshot or resume reply is drawn for the grid the PTY has now.
      this.addPoint(
        { seq, epoch: this.ring.epoch, size: this.ring.currentSize() },
        this.pending,
        continuation
      )
    }
  }

  noteSentFrame(opcode: TerminalStreamOpcode): void {
    // A snapshot replaced the client's screen, so earlier counts no longer say what it shows.
    if (opcode === TerminalStreamOpcode.SnapshotStart) {
      this.shownSeq = null
      this.clearPoints()
    }
  }

  /** The text frames for one Output chunk, counted as each is handed out to send. */
  *outputFrames(data: string, meta?: TerminalOutputMeta): Generator<TerminalOutputFrameChunk> {
    const startSeq =
      typeof meta?.seq === 'number' ? meta.seq - (meta.rawLength ?? data.length) : undefined
    // Output that doesn't continue the shown seq ends resume for this stream.
    if (startSeq !== this.shownSeq) {
      this.shownSeq = null
    } else if (meta?.filteredReplay && typeof meta.seq === 'number') {
      yield* this.filteredReplayFrames(data, meta, meta.seq)
      return
    }
    // Most mobile writes fit one packet. Avoid allocating a second iterator for each of them.
    if (data && fitsTerminalOutputFrameByLength(data.length)) {
      const bytes = encodeTerminalStreamText(data)
      yield { bytes, displayLength: data.length, seq: meta?.seq }
      this.units += data.length
      if (this.shownSeq !== null && typeof meta?.seq === 'number') {
        if (bytes.length === data.length) {
          this.capture(data, meta.seq, true, meta.transformed)
        } else {
          this.captureUnicode(data, bytes, meta.seq, meta.transformed)
        }
        this.shownSeq = meta.seq
        this.addOutputPoint(meta.seq)
      }
      return
    }
    let offset = 0
    let simple = true
    // Three bytes per UTF-16 unit rule out both ESC and C1.
    let onlyThreeByteUnits = !this.pending
    for (const frame of iterateTerminalOutputFrameChunks(data, meta, 'text')) {
      yield frame
      this.units += frame.displayLength
      if (this.shownSeq === null) {
        continue
      }
      offset += frame.displayLength
      onlyThreeByteUnits &&= frame.bytes.length === frame.displayLength * 3
      const noEsc: boolean =
        onlyThreeByteUnits ||
        (!this.pending &&
          simple &&
          !meta?.transformed &&
          typeof frame.seq === 'number' &&
          startSeq !== undefined &&
          frame.seq - offset === startSeq &&
          this.ring.hasNoEsc(startSeq, frame.seq))
      // A C1 starts with 0xc2. U+FEFF (0xef 0xbb 0xbf) only matters inside an escape.
      if (simple && !onlyThreeByteUnits && frame.bytes.length !== frame.displayLength) {
        simple = !frame.bytes.includes(0xc2) && (noEsc || !frame.bytes.includes(0xef))
      }
      if (typeof frame.seq === 'number') {
        this.shownSeq = frame.seq
        if (simple && noEsc) {
          this.addOutputPoint(frame.seq)
        } else if (frame.seq === meta?.seq) {
          this.capture(data, frame.seq, simple, meta.transformed)
          this.addOutputPoint(frame.seq)
        } else {
          this.addOutputPoint(frame.seq, { text: data.slice(0, offset), simple })
        }
      }
    }
    // A span stripped to nothing sends no frame but still advances the seq the client shows.
    if (this.shownSeq !== null && typeof meta?.seq === 'number' && this.shownSeq !== meta.seq) {
      this.shownSeq = meta.seq
      this.addOutputPoint(meta.seq)
    }
  }

  /** Output the client missed after receiving `units`, or null unless that is a recorded point the ring still holds. */
  readGap(units: number, currentSeq: number): TerminalResumeGap | null {
    const index = this.points.findLastIndex((candidate) => candidate?.units === units)
    const point = index >= this.head ? this.points[index] : undefined
    if (!point) {
      return null
    }
    const output = this.ring.readAfter(point, currentSeq)
    if (!output) {
      return null
    }
    const gap: TerminalResumeGap = { seq: point.seq, before: prefix(point.pending), output }
    if (point.continuation) {
      gap.continuation = point.continuation
    }
    return gap
  }

  private *filteredReplayFrames(
    data: string,
    meta: TerminalOutputMeta,
    seq: number
  ): Generator<TerminalOutputFrameChunk> {
    // Filtering has no inverse. Each receipt owes the exact suffix through this same final PTY seq.
    this.shownSeq = seq
    if (meta.filteredReplay === 'start') {
      this.pending = advance(this.pending, data, false)
    }
    let offset = 0
    for (const frame of iterateTerminalOutputFrameChunks(data, meta, 'text')) {
      yield frame
      this.units += frame.displayLength
      offset += frame.displayLength
      if (this.shownSeq !== null) {
        this.addOutputPoint(seq, undefined, data.slice(offset))
      }
    }
  }

  private captureUnicode(
    data: string,
    bytes: Uint8Array,
    seq: number,
    transformed?: boolean
  ): void {
    // Three bytes per UTF-16 unit leave no room for either ESC or C1.
    if (!this.pending && bytes.length === data.length * 3) {
      return
    }
    const start = data.lastIndexOf('\x1b')
    if (start !== -1) {
      const hint = !transformed && this.ring.scannedTail(seq, data.length)
      const tail = data.slice(start)
      this.pending =
        hint && !hint.after && !C1_OR_BOM.test(tail) ? undefined : advance(undefined, tail, false)
    } else if (this.pending || bytes.includes(0xc2)) {
      this.pending = advance(this.pending, data, false)
    }
  }

  private capture(data: string, seq: number, simple: boolean, transformed?: boolean): void {
    const hint = simple && !transformed && this.ring.scannedTail(seq, data.length)
    if (hint) {
      if (!hint.after && !this.pending) {
        return
      }
      // An OSC that stayed open without a restart still owns the rest of the same clipboard payload.
      if (this.pending === CLIPBOARD && hint.after.startsWith('\x1b]') && !data.includes('\x1b')) {
        return
      }
      // Never keep a copy of a growing escape at every receipt, or trust an inert capped prefix.
      if (
        !this.pending?.previous &&
        hint.before === (this.pending?.text ?? '') &&
        hint.after.length <= 12 &&
        (!hint.after || !mayBeCappedPartialEscapeTail(hint.after))
      ) {
        this.pending = !hint.after
          ? undefined
          : hint.after.startsWith(CLIPBOARD.text) ||
              (hint.after.includes('5') && opensClipboard(undefined, hint.after))
            ? CLIPBOARD
            : { text: hint.after, length: hint.after.length }
        return
      }
    }
    this.pending = advance(this.pending, data, simple)
  }

  private addOutputPoint(
    seq: number,
    partial?: { text: string; simple: boolean },
    continuation?: string
  ): void {
    // Output after a reset lands on a screen that still shows text from before it, which no snapshot now matches.
    if (this.ring.epoch !== this.epoch) {
      this.shownSeq = null
      this.clearPoints()
      return
    }
    const point = this.ring.pointAt(seq)
    if (point) {
      // A split frame needs only its parser state. Keeping the slice can pin the entire batch.
      const pending = partial ? advance(this.pending, partial.text, partial.simple) : this.pending
      this.addPoint(point, pending, continuation)
    }
  }

  private addPoint(
    point: PublishedOutputPoint,
    pending: Pending | undefined,
    continuation?: string
  ): void {
    if (this.points.at(-1)?.units === this.units) {
      this.points.pop()
    }
    const next: ResumePoint = {
      seq: point.seq,
      epoch: point.epoch,
      size: point.size,
      units: this.units
    }
    if (pending) {
      next.pending = pending
    }
    if (continuation) {
      next.continuation = continuation
    }
    this.points.push(next)
    let head = this.head
    while (head < this.points.length && !this.ring.covers(this.points[head]!)) {
      this.points[head] = undefined
      head += 1
    }
    this.head = Math.max(head, this.points.length - MAX_RESUME_POINTS)
    if (this.head * 2 >= this.points.length) {
      this.points = this.points.slice(this.head)
      this.head = 0
    }
  }

  private clearPoints(): void {
    this.pending = undefined
    this.points = []
    this.head = 0
  }
}

/** Output text frames, counted on a resumable stream's ledger as each is handed out to send. */
export function iterateStreamOutputFrames(
  ledger: TerminalStreamResumeLedger | null | undefined,
  data: string,
  meta?: TerminalOutputMeta
): Iterable<TerminalOutputFrameChunk> {
  return ledger
    ? ledger.outputFrames(data, meta)
    : iterateTerminalOutputFrameChunks(data, meta, 'text')
}
