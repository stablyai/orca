import { LEAVE_SEQUENCE } from '#shared/terminal/output/terminal-covered-output-signals'

const STATUS_REPORT_START = '\x1b]9999;'
// eslint-disable-next-line no-control-regex -- terminal control sequences
const REPORT_END = /[\x07\x1b]/

/**
 * The unfinished escape that the image on screen left the terminal in, until output follows it. Whatever is
 * written behind an image must leave the terminal there again.
 */
export class ShownImageEscape {
  private image: {
    tail: string
    pushedAs: number
    heldBack?: { tail: string; seq: number }
  } | null = null

  /** @param imageNumber which of the images that the host pushed it is */
  notePushedPainted(tail = '', imageNumber: number): void {
    this.image = { tail, pushedAs: imageNumber }
  }

  /**
   * An image that the pane asked for. Returns the escape to write now: the app keeps back what may start a status
   * report and takes the rest out of the output, so such a start waits until the output shows who reads the rest.
   */
  noteAnswerPainted(tail = '', seq: number | undefined): string {
    const mayBeReport =
      tail !== '' && (tail.startsWith(STATUS_REPORT_START) || STATUS_REPORT_START.startsWith(tail))
    const heldBack = mayBeReport && seq !== undefined ? { tail, seq } : undefined
    this.image = { tail: heldBack ? '' : tail, pushedAs: Infinity, heldBack }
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
    if (!data || seq === undefined) {
      return ''
    }
    const heldBack = this.image?.heldBack
    this.noteContinued()
    const restLength = heldBack ? seq - heldBack.seq : 0
    if (!heldBack || restLength <= 0 || restLength > (rawLength ?? data.length)) {
      return ''
    }
    const rest = (unstrippedData ?? data).slice(-restLength)
    const end = rest.search(REPORT_END)
    const isRestInData =
      rest.length === restLength && data.startsWith(end === -1 ? rest : rest.slice(0, end + 1))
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
