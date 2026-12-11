const PAGES_PER_TICK = 256
const PAGE = { kind: 'derived-json-cleanup' } as const

/** One-time background pass clearing legacy redundant outline JSON and compressing wire JSON; stops once finished. */
export class JournalDerivedJsonCleanupPass {
  private done = false

  async tick(pages: (page: typeof PAGE, limit: number) => Promise<boolean>): Promise<void> {
    if (this.done) {
      return
    }
    this.done = !(await pages(PAGE, PAGES_PER_TICK))
  }
}
