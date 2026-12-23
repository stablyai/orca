import { setImmediate } from 'node:timers/promises'
import type { JournalSqlOwner } from './journal-sql-owner'
import type { JournalSqlReaderPool } from './journal-sql-reader-pool'

// About 8k saved outputs a minute at the shared 10% duty cycle.
const PAGES_PER_TICK = 256
const PAGE = { kind: 'stored-output-compaction' } as const

export type JournalStoredOutputPassHost = {
  readonly writer: Pick<JournalSqlOwner, 'maintain'>
  readonly readers: Pick<JournalSqlReaderPool, 'database'>
  readonly stopped: AbortController
  pages: (
    page: typeof PAGE,
    limit: number,
    onPage?: (page: { more: unknown; oversizedRowId?: unknown }) => void
  ) => Promise<boolean>
  rest: (started: number) => Promise<void>
}

/**
 * The background pass compressing outputs saved before writes were on, stripping legacy inline
 * previews, and preserving saved text. New outputs are compressed as they are written, so one pass
 * to the end serves the launch until writes come back on.
 */
export class JournalStoredOutputPass {
  private done = false
  private resumes = 0

  /** Writes turned back on: the pass picks up from its saved cursor at the next tick. */
  resume(): void {
    this.done = false
    this.resumes++
  }

  /** Runs up to `PAGES_PER_TICK` compaction pages, preparing any >512 KiB row off the writer. */
  async tick(host: JournalStoredOutputPassHost): Promise<void> {
    if (this.done) {
      return
    }
    const resumes = this.resumes
    let remaining = PAGES_PER_TICK
    let more = false
    while (remaining > 0 && !host.stopped.signal.aborted) {
      let oversizedRowId: number | undefined
      let ran = 0
      more = await host.pages(PAGE, remaining, (page) => {
        ran++
        if ('oversizedRowId' in page && typeof page.oversizedRowId === 'number') {
          oversizedRowId = page.oversizedRowId
        }
      })
      remaining -= Math.max(1, ran)
      if (oversizedRowId === undefined) {
        break
      }
      if (host.stopped.signal.aborted) {
        more = true
        break
      }
      await setImmediate()
      if (host.stopped.signal.aborted) {
        more = true
        break
      }
      const prepStart = performance.now()
      const prepared = await host.readers.database(
        { kind: 'stored-output-prepare-oversized', rowid: oversizedRowId },
        { signal: host.stopped.signal }
      )
      await host.rest(prepStart)
      if (prepared.kind !== 'stored-output-prepared') {
        throw new Error('journal reader returned no prepared stored output')
      }
      if (host.stopped.signal.aborted) {
        more = true
        break
      }
      const commitStart = performance.now()
      const committed = await host.writer.maintain({
        kind: 'stored-output-commit-prepared',
        prepared
      })
      await host.rest(commitStart)
      if (
        !committed ||
        typeof committed !== 'object' ||
        !('more' in committed) ||
        !committed.more
      ) {
        more = false
        break
      }
      more = true
    }
    // A resume during this run means writes came back on after a page that saw them off.
    this.done = !more && resumes === this.resumes
  }
}
