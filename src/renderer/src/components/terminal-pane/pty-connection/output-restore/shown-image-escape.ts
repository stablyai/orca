import { LEAVE_SEQUENCE } from '#shared/terminal/output/terminal-covered-output-signals'

/**
 * The unfinished escape that the image on screen left the terminal in, until output follows it. Whatever is
 * written behind an image must leave the terminal there again.
 */
export class ShownImageEscape {
  private image: { tail: string; pushedAs: number } | null = null

  /** @param pushedAs the number of an image that the host pushed; leave it out for one that the pane asked for */
  notePainted(tail = '', pushedAs = Infinity): void {
    this.image = { tail, pushedAs }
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
