import { LEAVE_SEQUENCE } from '#shared/terminal/output/terminal-covered-output-signals'

const STATUS_REPORT_START = '\x1b]9999;'
// eslint-disable-next-line no-control-regex -- terminal control sequences
const NEW_SEQUENCE = /^\x1b[^\\]/
// eslint-disable-next-line no-control-regex -- terminal control sequences
const REPORT_END = /[\x07\x1b]/

function mayBeReport(escape: string): boolean {
  return (
    escape !== '' &&
    (escape.startsWith(STATUS_REPORT_START) || STATUS_REPORT_START.startsWith(escape))
  )
}

/**
 * The unfinished escape that the image on screen left the terminal in, until output follows it. Whatever is
 * written behind an image must leave the terminal there again.
 */
export class ShownImageEscape {
  private image: {
    tail: string
    seq: number | undefined
    pushedAs: number
    heldBack?: { tail: string; seq: number }
    string?: string
  } | null = null

  /** @param imageNumber which of the images that the host pushed it is */
  notePushedPainted(tail = '', imageNumber: number, seq?: number): void {
    this.image = { tail, seq, pushedAs: imageNumber }
  }

  /**
   * An image that the pane asked for. Returns the escape to write now: the app keeps back what may start a status
   * report and takes the rest out of the output, so such a start waits until the output shows who reads the rest.
   */
  noteAnswerPainted(tail = '', seq: number | undefined): string {
    if (tail.length > 1 && tail.endsWith('\x1b') && !mayBeReport(tail)) {
      // The app may keep back that ESC and all that follows it, so the string ends here.
      const heldBack = seq === undefined ? undefined : { tail: '\x1b', seq }
      this.image = { tail: '', seq, pushedAs: Infinity, heldBack, string: `${tail}\\` }
      return ''
    }
    const heldBack = mayBeReport(tail) && seq !== undefined ? { tail, seq } : undefined
    this.image = { tail: heldBack ? '' : tail, seq, pushedAs: Infinity, heldBack }
    return this.image.tail
  }

  /** Returns what the output needs before it when it is written. */
  continueWith(
    data: string,
    {
      seq,
      rawLength,
      unstrippedData
    }: { seq?: number; rawLength?: number; unstrippedData?: string }
  ): string {
    const { heldBack, tail, seq: imageSeq } = this.image ?? {}
    if (seq === undefined) {
      // Older hosts send the queries of output that an image shows; one must not run the escape of that image.
      return tail && imageSeq !== undefined && NEW_SEQUENCE.test(data) ? '\x18' : ''
    }
    if (!data) {
      return ''
    }
    this.noteContinued()
    const isOlder = seq - (rawLength ?? data.length) < (imageSeq ?? 0)
    if (tail && isOlder && seq - data.length !== imageSeq) {
      // An older host sent a block that began before its image, so this is not the rest of the escape.
      return '\x18'
    }
    const restLength = heldBack ? seq - heldBack.seq : 0
    if (!heldBack || restLength <= 0 || restLength > (rawLength ?? data.length)) {
      return ''
    }
    const rest = (unstrippedData ?? data).slice(-restLength)
    const end = rest.search(REPORT_END)
    // The app takes out, or keeps back, only what can be a report.
    const isUpToReport = end > 0 && mayBeReport(rest.slice(end))
    const isRestInData =
      rest.length === restLength &&
      data.startsWith(end === -1 ? rest : rest.slice(0, isUpToReport ? end : end + 1))
    return isRestInData ? heldBack.tail : ''
  }

  /** Output was written, or lost, so what comes next no longer continues the image. */
  noteContinued(): void {
    this.image = null
  }

  /** '' when the image ends in none, when an older host left it out, or when the terminal is past the image. */
  get tail(): string {
    return this.image?.tail ?? ''
  }

  /** Whether the image still ends the output at `seq`, inside the escape `tail`. */
  endsAt(seq: number, tail: string): boolean {
    return (
      tail !== '' && this.image?.seq === seq && (this.image.heldBack?.tail ?? this.tail) === tail
    )
  }

  /**
   * Once: what to write for a string whose end an answer cut in half. It follows all signals behind the image, and
   * the terminal ignores clipboard writes while an image paints.
   */
  takeCutString(): string {
    const string = this.image?.string
    if (!this.image || !string) {
      return ''
    }
    this.image.string = ''
    return `${LEAVE_SEQUENCE}${string}`
  }

  /** Whether the image ends at `seq` in the first half of a string's end, and does not tell the string. */
  hidesStringAt(seq: number): boolean {
    return this.endsAt(seq, '\x1b') && this.image?.string === undefined
  }

  get isPushed(): boolean {
    return this.image !== null && this.image.pushedAs !== Infinity
  }

  /**
   * Text that the host sent in place of output which one of its images shows ends in the escape of that image.
   * @param imagesBefore how many images the host had pushed when it came
   */
  placeStandIn(text: string, imagesBefore: number): string {
    return this.image === null || imagesBefore >= this.image.pushedAs
      ? text
      : `${LEAVE_SEQUENCE}${text}${LEAVE_SEQUENCE}${this.image.tail}`
  }
}
