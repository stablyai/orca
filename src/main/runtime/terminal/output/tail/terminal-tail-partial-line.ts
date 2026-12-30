import { ownRetainedString } from '#shared/text/own-retained-string'
import {
  isLowSurrogate,
  sliceFromCodeUnitStart,
  sliceTailAtCodeUnitLimit
} from '#shared/text/surrogate-safe-text-slice'
import { terminalLineContentEnd, trimTerminalLineRight } from './terminal-tail-line-controls'
import { MAX_TAIL_CHARS, MAX_TAIL_PARTIAL_CHARS } from './terminal-tail-limits'

// A flat head can be sliced repeatedly while new chunks accumulate in the rope behind it.
// Once the moving limit reaches the rope, slicing flattens it once and promotes it to the head.
class BoundedText {
  readonly length: number

  constructor(
    private readonly head: string,
    private readonly tail: string
  ) {
    this.length = head.length + tail.length
  }

  append(text: string, limit: number, owned = false): BoundedText {
    if (!text) {
      return this
    }
    const excess = this.length + text.length - limit
    if (excess <= 0) {
      return new BoundedText(this.head, this.tail + (owned ? text : ownRetainedString(text)))
    }
    if (excess >= this.length) {
      return new BoundedText('', ownRetainedString(sliceRetainedSuffix(text, excess - this.length)))
    }
    if (excess < this.head.length) {
      return new BoundedText(
        sliceFromCodeUnitStart(this.head, excess),
        this.tail + (owned ? text : ownRetainedString(text))
      )
    }
    return new BoundedText(
      sliceRetainedSuffix(this.tail, excess - this.head.length),
      owned ? text : ownRetainedString(text)
    )
  }

  text(): string {
    return this.head + this.tail
  }
}

function sliceRetainedSuffix(text: string, start: number): string {
  // At zero there may still be a split pair across two retained segments.
  return text.slice(isLowSurrogate(text.charCodeAt(start)) ? start + 1 : start)
}

const EMPTY_TEXT = new BoundedText('', '')

export type TerminalPartialLine = string | RetainedTerminalPartial

export class RetainedTerminalPartial {
  private static readonly plain = new RetainedTerminalPartial(
    EMPTY_TEXT,
    EMPTY_TEXT,
    MAX_TAIL_CHARS,
    false,
    false
  )
  private static readonly redraw = new RetainedTerminalPartial(
    EMPTY_TEXT,
    EMPTY_TEXT,
    MAX_TAIL_PARTIAL_CHARS,
    false,
    false
  )

  private constructor(
    private readonly content: BoundedText,
    private readonly padding: BoundedText,
    private readonly limit: number,
    readonly clipped: boolean,
    private readonly paddingClipped: boolean
  ) {}

  static append(previous: TerminalPartialLine, text: string): RetainedTerminalPartial {
    return RetainedTerminalPartial.from(previous).append(text)
  }

  static complete(previous: TerminalPartialLine, text: string): { text: string; clipped: boolean } {
    const partial = RetainedTerminalPartial.from(previous)
    const end = terminalLineContentEnd(text)
    if (!partial.clipped && (end === 0 || !partial.wouldClipContent(end, MAX_TAIL_CHARS))) {
      return {
        text: end === 0 ? partial.trimmedText() : partial.text() + text.slice(0, end),
        clipped: false
      }
    }
    const completed = end === 0 ? partial : partial.append(text.slice(0, end))
    return {
      text: sliceTailAtCodeUnitLimit(completed.trimmedText(), MAX_TAIL_PARTIAL_CHARS),
      clipped: true
    }
  }

  static fromRedraw(text: string, clipped = false): RetainedTerminalPartial {
    const redraw = clipped
      ? new RetainedTerminalPartial(EMPTY_TEXT, EMPTY_TEXT, MAX_TAIL_PARTIAL_CHARS, true, false)
      : RetainedTerminalPartial.redraw
    return redraw.append(text)
  }

  private static from(previous: TerminalPartialLine): RetainedTerminalPartial {
    return typeof previous === 'string' ? RetainedTerminalPartial.plain.append(previous) : previous
  }

  get isEmptyPlain(): boolean {
    return this.limit === MAX_TAIL_CHARS && this.length === 0
  }

  get length(): number {
    return this.content.length + this.padding.length
  }

  get contentLength(): number {
    return this.content.length
  }

  private wouldClipContent(end: number, limit: number): boolean {
    return this.paddingClipped || this.length + end > limit
  }

  private append(text: string): RetainedTerminalPartial {
    if (!text) {
      return this
    }
    const end = terminalLineContentEnd(text)
    if (end === 0) {
      return new RetainedTerminalPartial(
        this.content,
        this.padding.append(text, this.limit),
        this.limit,
        this.clipped,
        this.paddingClipped || this.padding.length + text.length > this.limit
      )
    }
    // A blank suffix becomes chargeable only when followed by a nonblank code unit.
    const clipped = this.clipped || this.wouldClipContent(end, this.limit)
    // Once clipped, keep only the bounded suffix so earlier lines are not evicted by a dead prefix.
    const nextLimit = clipped ? MAX_TAIL_PARTIAL_CHARS : this.limit
    // Clipped padding already fills the suffix. Unclipped padding owns all its pieces.
    const beforeText = this.paddingClipped
      ? this.padding
      : this.content.append(this.padding.text(), nextLimit, true)
    const content = beforeText.append(text.slice(0, end), nextLimit)
    const padding = EMPTY_TEXT.append(text.slice(end), nextLimit)
    return new RetainedTerminalPartial(
      content,
      padding,
      nextLimit,
      clipped,
      text.length - end > nextLimit
    )
  }

  trimmedText(): string {
    return this.content.text()
  }

  text(): string {
    return this.content.text() + this.padding.text()
  }

  equals(other: TerminalPartialLine): boolean {
    if (typeof other === 'string') {
      return (
        this.limit === MAX_TAIL_CHARS &&
        !this.clipped &&
        !this.paddingClipped &&
        this.text() === other
      )
    }
    return (
      this.limit === other.limit &&
      this.clipped === other.clipped &&
      this.paddingClipped === other.paddingClipped &&
      this.length === other.length &&
      this.text() === other.text()
    )
  }
}

export function trimTerminalPartialLine(line: TerminalPartialLine): string {
  return typeof line === 'string' ? trimTerminalLineRight(line) : line.trimmedText()
}

export function terminalPartialLinesEqual(
  left: TerminalPartialLine,
  right: TerminalPartialLine
): boolean {
  return (
    left === right ||
    (typeof left !== 'string' && left.equals(right)) ||
    (typeof right !== 'string' && right.equals(left))
  )
}
