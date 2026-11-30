import { setImmediate, setTimeout as delay } from 'node:timers/promises'
import type { JournalSqlOwner } from './journal-sql-owner'
import type { JournalSqlReaderPool } from './journal-sql-reader-pool'
import type { JournalBackgroundConversions } from './journal-sql-conversions'
import type { JournalSqlActivity } from './journal-sql-activity'
import type { JournalPagedMaintenanceKind, JournalSqlMaintenance } from './journal-sql-maintenance'
import { JournalSavedChatConversion } from './journal-saved-chat-conversion'

const MINUTE = 60_000
const COMPACTION_INTERVAL = 6 * 60 * MINUTE
// About 8k saved outputs a minute at the shared 10% duty cycle.
const STORED_OUTPUT_PAGES_PER_TICK = 256
const STORED_OUTPUT_PAGE = { kind: 'stored-output-compaction' } as const

/** Idle conversion and periodic pruning share one owner; activity never blocks retired cleanup. */
export class JournalSqlBackgroundMaintenance {
  readonly stopped = new AbortController()
  private running: Promise<void> | undefined
  private discover = false
  private sweep = false
  private periodic = false
  private reclaim = 0
  // New outputs are compressed as they are written, so one pass to the end serves the launch.
  private storedOutputDone = false
  private storedOutputResumes = 0
  private retiredAfter: string | null = null
  private retiredThrough: string | null = null
  private resume = false
  private readonly savedChats: JournalSavedChatConversion
  private work = 0
  private wake = new AbortController()
  private timer: NodeJS.Timeout | undefined

  constructor(
    private readonly writer: Pick<JournalSqlOwner, 'maintain'>,
    private readonly readers: Pick<JournalSqlReaderPool, 'database'>,
    private readonly conversions: JournalBackgroundConversions,
    private readonly activity: JournalSqlActivity,
    private readonly onError: (error: unknown, sessionId?: string) => void,
    private readonly onTick?: () => void
  ) {
    this.savedChats = new JournalSavedChatConversion(
      readers,
      conversions,
      () => this.boundary(),
      (sessionId) => this.serviceWhile(conversions.ensure(sessionId, false)),
      (error, sessionId) => this.report(error, sessionId)
    )
  }

  legacy?: { run(): Promise<void> }

  start(): Promise<void> {
    if (this.stopped.signal.aborted) {
      return Promise.resolve()
    }
    this.discover = true
    this.armPeriodic()
    return this.requestSweep()
  }

  /** Writes turned back on: the pass picks up from its saved cursor at the next tick. */
  resumeStoredOutput(): void {
    this.storedOutputDone = false
    this.storedOutputResumes++
  }

  requestSweep(): Promise<void> {
    if (this.stopped.signal.aborted) {
      return Promise.resolve()
    }
    this.sweep = true
    return this.requestRun()
  }

  private armPeriodic(): void {
    if (this.stopped.signal.aborted || this.timer) {
      return
    }
    this.timer = setTimeout(() => {
      this.timer = undefined
      try {
        this.onTick?.()
      } catch (error) {
        this.report(error)
      }
      this.periodic = true
      // Conversion a storage backoff stopped resumes once it ends, without comparing chats again.
      this.resume ||= this.conversions.resumed()
      this.reclaim = 1024
      this.wake.abort()
      this.wake = new AbortController()
      this.armPeriodic()
      void this.requestRun()
    }, MINUTE)
    this.timer.unref()
  }

  private requestRun(): Promise<void> {
    this.running ??= this.run().finally(() => {
      this.running = undefined
    })
    return this.running.then(() =>
      !this.stopped.signal.aborted && (this.discover || this.sweep || this.periodic)
        ? this.requestRun()
        : undefined
    )
  }

  stop(): void {
    this.stopped.abort()
    clearTimeout(this.timer)
    this.timer = undefined
  }

  async settled(): Promise<void> {
    await this.running
  }

  async boundary(): Promise<boolean> {
    while (!this.stopped.signal.aborted) {
      await this.runOrdinaryWork()
      if (this.periodic) {
        continue
      }
      await this.activity.waitForIdle(AbortSignal.any([this.stopped.signal, this.wake.signal]))
      await setImmediate()
      if (!this.periodic) {
        return !this.stopped.signal.aborted
      }
    }
    return false
  }

  private async run(): Promise<void> {
    while (!this.stopped.signal.aborted && (this.discover || this.sweep || this.periodic)) {
      await this.runOrdinaryWork().then(() => this.legacy?.run())
      if (this.discover || this.resume) {
        const compare = this.discover
        this.discover = this.resume = false
        try {
          if (compare) {
            await this.conversions.compareLegacyChats(() => this.boundary())
          }
          await this.savedChats.run()
        } catch (error) {
          this.report(error)
        }
      }
    }
  }

  private async runOrdinaryWork(): Promise<void> {
    if (this.periodic && !this.stopped.signal.aborted) {
      this.periodic = false
      this.sweep = true
      try {
        const state = await this.writer.maintain({ kind: 'compaction-state' })
        if (
          !state ||
          typeof state !== 'object' ||
          !('kind' in state) ||
          state.kind !== 'compaction-state'
        ) {
          throw new Error('journal writer returned no compaction state')
        }
        const now = Date.now()
        if (state.completedAt === null || now - state.completedAt >= COMPACTION_INTERVAL) {
          await this.pages({ kind: 'event-tail-prune', now })
          if (!this.stopped.signal.aborted) {
            await this.writer.maintain({ kind: 'compaction-complete', now: Date.now() })
          }
        }
        await this.pages({ kind: 'page-reclaim' }, this.reclaim)
        if (!this.storedOutputDone) {
          const resumes = this.storedOutputResumes
          const more = await this.pages(STORED_OUTPUT_PAGE, STORED_OUTPUT_PAGES_PER_TICK)
          // A resume during this run means writes came back on after a page that saw them off.
          this.storedOutputDone = !more && resumes === this.storedOutputResumes
        }
      } catch (error) {
        this.report(error)
      }
    }
    if (this.sweep && !this.stopped.signal.aborted) {
      this.sweep = false
      try {
        await this.retiredPages()
      } catch (error) {
        this.report(error)
      }
      try {
        await this.forgottenChats()
      } catch (error) {
        this.report(error)
      }
    }
  }

  /** Rows of chats the record store deleted, page by page like retired epochs. */
  private async forgottenChats(): Promise<void> {
    let after: string | null = null
    while (!this.stopped.signal.aborted) {
      await setImmediate()
      const page = await this.readers.database({ kind: 'forgotten-chats', after })
      if (page.kind !== 'forgotten-chats') {
        throw new Error('journal reader returned no forgotten chats')
      }
      for (const sessionId of page.sessionIds) {
        await this.pages({ kind: 'chat-discard', sessionId })
        if (this.stopped.signal.aborted) {
          return
        }
      }
      if (page.sessionIds.length === 0) {
        return
      }
      after = page.sessionIds.at(-1)!
    }
  }

  private async retiredPages(): Promise<void> {
    while (!this.stopped.signal.aborted) {
      await setImmediate()
      if (this.stopped.signal.aborted) {
        return
      }
      const started = performance.now()
      const page = await this.readers.database({
        kind: 'retired-heads',
        after: this.retiredAfter,
        through: this.retiredThrough
      })
      await this.rest(started)
      if (page.kind !== 'retired-heads') {
        throw new Error('journal reader returned no retired heads')
      }
      this.retiredThrough = page.through
      if (page.heads.length === 0) {
        this.retiredAfter = null
        this.retiredThrough = null
        return
      }
      for (const target of page.heads) {
        await this.pages({ kind: 'domain-retired-prune', ...target })
        if (this.stopped.signal.aborted) {
          return
        }
        this.retiredAfter = target.sessionId
      }
    }
  }

  private async pages(
    operation: Extract<JournalSqlMaintenance, { kind: JournalPagedMaintenanceKind }>,
    limit = Infinity
  ): Promise<boolean> {
    // True while pages remain past `limit` or a stop cut the run short.
    for (let unit = 0; unit < limit && !this.stopped.signal.aborted; unit++) {
      if (operation.kind !== 'page-reclaim' && this.reclaim > 0) {
        await this.pages({ kind: 'page-reclaim' }, 1)
      }
      await setImmediate()
      if (this.stopped.signal.aborted) {
        return true
      }
      const started = performance.now()
      const result = await this.writer.maintain(operation)
      if (!result || typeof result !== 'object' || !('more' in result)) {
        throw new Error('journal writer returned no maintenance page')
      }
      if (operation.kind === 'page-reclaim') {
        this.reclaim = result.more ? Math.max(0, this.reclaim - 1) : 0
      }
      await this.rest(started)
      if (!result.more) {
        return false
      }
    }
    return true
  }

  async rest(started: number): Promise<void> {
    this.work += performance.now() - started
    if (this.work >= 25) {
      try {
        await delay(this.work * 9, undefined, { signal: this.stopped.signal, ref: false })
      } catch (error) {
        if (!this.stopped.signal.aborted) {
          throw error
        }
      }
      this.work = 0
    }
  }

  async serviceWhile<T>(work: Promise<T>): Promise<T> {
    let complete = false
    const settled = work.then(
      () => (complete = true),
      () => (complete = true)
    )
    while (!complete && !this.stopped.signal.aborted) {
      await this.runOrdinaryWork()
      const signal = AbortSignal.any([this.stopped.signal, this.wake.signal])
      if (complete || signal.aborted) {
        continue
      }
      let ready = () => {}
      const wake = new Promise<void>((resolve) => {
        ready = resolve
        signal.addEventListener('abort', ready, { once: true })
      })
      try {
        await Promise.race([settled, wake])
      } finally {
        signal.removeEventListener('abort', ready)
      }
    }
    return complete ? work : Promise.reject(new Error('journal maintenance stopped'))
  }

  private report(error: unknown, sessionId?: string): void {
    if (!this.stopped.signal.aborted) {
      this.onError(error, sessionId)
    }
  }
}
