// About 8k saved outputs a minute at the shared 10% duty cycle.
const PAGES_PER_TICK = 256
const PAGE = { kind: 'stored-output-compaction' } as const

/**
 * The background pass compressing outputs saved before writes were on. New outputs are compressed
 * as they are written, so one pass to the end serves the launch until writes come back on.
 */
export class JournalStoredOutputPass {
  private done = false
  private resumes = 0

  /** Writes turned back on: the pass picks up from its saved cursor at the next tick. */
  resume(): void {
    this.done = false
    this.resumes++
  }

  /** `pages` runs up to `limit` pages of `page` and says whether more remain. */
  async tick(pages: (page: typeof PAGE, limit: number) => Promise<boolean>): Promise<void> {
    if (this.done) {
      return
    }
    const resumes = this.resumes
    const more = await pages(PAGE, PAGES_PER_TICK)
    // A resume during this run means writes came back on after a page that saw them off.
    this.done = !more && resumes === this.resumes
  }
}
