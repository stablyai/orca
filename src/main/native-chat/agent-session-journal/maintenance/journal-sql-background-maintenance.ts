import { setImmediate, setTimeout as delay } from 'node:timers/promises'
import type { JournalSqlOwner } from '../journal-sql-owner'
import type { JournalSqlReaderPool } from '../journal-sql-reader-pool'
import type { JournalBackgroundConversions } from '../conversion/journal-sql-conversions'
import type { JournalSqlActivity } from './journal-sql-activity'
import type { JournalPagedMaintenanceKind, JournalSqlMaintenance } from '../journal-sql-maintenance'
import { JournalSavedChatConversion } from '../conversion/journal-saved-chat-conversion'
import { DeletedChatsDiscardPass } from '../../../telemetry/deleted-chats-telemetry'
import { JournalStoredOutputPass } from '../output/journal-stored-output-pass'
import { JournalDerivedJsonCleanupPass } from './journal-derived-json-cleanup-pass'
import { completeJournalPromptEligibility } from '../chat-reads/journal-sql-point-request'
import { JournalMaintenanceIdleGate } from './journal-sql-maintenance-idle-gate'

const MINUTE = 60_000
const COMPACTION_INTERVAL = 6 * 60 * MINUTE

/** Idle conversion and periodic pruning share one owner; activity never blocks retired cleanup. */
export class JournalSqlBackgroundMaintenance {
  readonly stopped = new AbortController()
  private running: Promise<void> | undefined
  private discover = false
  private sweep = false
  private periodic = false
  /** Resumed when compressed writes turn back on. */
  readonly storedOutput = new JournalStoredOutputPass()
  private readonly derivedJsonCleanup = new JournalDerivedJsonCleanupPass()
  private kimiCompactedGeneration = -1
  private retiredAfter: string | null = null
  private retiredThrough: string | null = null
  private resume = false
  private readonly savedChats: JournalSavedChatConversion
  private work = 0
  private wake = new AbortController()
  private timer: NodeJS.Timeout | undefined
  private readonly idleGate = new JournalMaintenanceIdleGate(COMPACTION_INTERVAL)

  constructor(
    readonly writer: Pick<JournalSqlOwner, 'maintain'> & { readonly mutationGeneration?: number },
    readonly readers: Pick<JournalSqlReaderPool, 'database'>,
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

  requestSweep(): Promise<void> {
    if (this.stopped.signal.aborted) {
      return Promise.resolve()
    }
    this.sweep = true
    this.idleGate.markDirty()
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

  get active(): boolean {
    return this.running !== undefined
  }

  async settled(): Promise<void> {
    await this.running
  }

  completePromptEligibility = (sessionId: string, signal?: AbortSignal): Promise<void> =>
    completeJournalPromptEligibility(this.writer, sessionId, this.stopped.signal, signal)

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
      const generation = this.writer.mutationGeneration
      this.idleGate.syncMutationGeneration(generation)
      let periodicSweep = this.idleGate.needsSweep
      try {
        const empty = await this.idleGate.runPeriodicPages(
          this.writer,
          (op, limit, onPage) => this.pages(op, limit, onPage),
          () => this.stopped.signal.aborted
        )
        await this.storedOutput.tick(this)
        await this.derivedJsonCleanup.tick((page, limit) => this.pages(page, limit))
        // An import that commits during the last page still needs the next idle tick.
        const imports = this.conversions.importGeneration
        if (
          this.kimiCompactedGeneration !== imports &&
          !this.activity.active &&
          !(await this.pages({ kind: 'kimi-reasoning-compaction' }, 128))
        ) {
          this.kimiCompactedGeneration = imports
        }
        // Reuse the writer's empty snapshot only for this tick, with no intervening writes.
        const unchanged = generation !== undefined && generation === this.writer.mutationGeneration
        if (empty && unchanged && this.retiredThrough === null) {
          this.idleGate.recordSweep(false)
          periodicSweep = false
        }
      } catch (error) {
        this.idleGate.markDirty()
        this.report(error)
      }
      this.sweep ||= periodicSweep
    }
    if (this.sweep && !this.stopped.signal.aborted) {
      this.sweep = false
      let failed = false
      const onError = (error: unknown): void => ((failed = true), this.report(error))
      await this.retiredPages().catch(onError)
      await this.forgottenChats().catch(onError)
      this.idleGate.recordSweep(failed)
    }
  }

  /** Rows of chats the record store deleted, page by page like retired epochs. */
  private async forgottenChats(): Promise<void> {
    const { signal } = this.stopped
    const pass = new DeletedChatsDiscardPass(signal)
    try {
      for (let after: string | null = null; !signal.aborted;) {
        await setImmediate(undefined, { signal })
        pass.stage = 'find'
        const page = await this.readers.database({ kind: 'forgotten-chats', after }, { signal })
        if (page.kind !== 'forgotten-chats') {
          throw new Error('journal reader returned no forgotten chats')
        }
        pass.stage = 'delete'
        for (const sessionId of page.sessionIds) {
          // Each page counts as it lands, so a later page's failure still reports what was freed.
          await this.pages({ kind: 'chat-discard', sessionId }, Infinity, (done) => pass.note(done))
          if (signal.aborted) {
            return
          }
        }
        after = page.sessionIds.at(-1) ?? null
        if (after === null) {
          return
        }
      }
    } catch (error) {
      pass.fail(error)
      throw error
    } finally {
      pass.report()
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

  async pages(
    operation: Extract<JournalSqlMaintenance, { kind: JournalPagedMaintenanceKind }>,
    limit = Infinity,
    onPage?: (page: { more: unknown }) => void
  ): Promise<boolean> {
    // True while pages remain past `limit` or a stop cut the run short.
    for (let unit = 0; unit < limit && !this.stopped.signal.aborted; unit++) {
      await setImmediate()
      if (
        this.stopped.signal.aborted ||
        (operation.kind === 'kimi-reasoning-compaction' && this.activity.active)
      ) {
        return true
      }
      const started = performance.now()
      const result = await this.writer.maintain(operation)
      if (!result || typeof result !== 'object' || !('more' in result)) {
        throw new Error('journal writer returned no maintenance page')
      }
      onPage?.(result)
      await this.rest(started)
      if (!result.more && 'deferred' in result && result.deferred) {
        return true
      }
      if (!result.more || ('oversizedRowId' in result && result.oversizedRowId !== undefined)) {
        return Boolean(result.more)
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
