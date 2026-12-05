import { setImmediate } from 'node:timers/promises'
import type { JournalSqlOwner } from './journal-sql-owner'
import type { JournalSqlReaderPool } from './journal-sql-reader-pool'
import { compareJournalLegacyChatsWhenIdle } from './journal-sql-legacy-compares'
import { isJournalSqlSourceContentFailure } from './journal-sql-failure'
import { isJournalReaderReplyLimitFailure } from './journal-sql-reader-reply-limit'
import { storageCapacityErrorCode } from '../../../shared/errors/storage-capacity-error'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import {
  JournalRetirementCancelledError,
  type JournalRetirementAuthority
} from './journal-retirement-permit'
import {
  JournalConversionStorageError,
  JournalConversionStorageBudget,
  isJournalConversionStorageError
} from './journal-conversion-storage-budget'

export {
  JournalConversionStorageError,
  isJournalConversionStorageError
} from './journal-conversion-storage-budget'

/** What idle maintenance drives: conversions, and the storage backoff that pauses them. */
export type JournalBackgroundConversions = Pick<
  JournalSqlConversions,
  'ensure' | 'compareLegacyChats' | 'deferred' | 'resumed' | 'passCompleted' | 'deferPass'
>

type Conversion = {
  promotion: AbortController
  result: Promise<string | null>
  retirement: boolean
}

function warnLegacy(step: string, sessionId: string, error: unknown): void {
  console.warn(
    `[agent-session-journal] ${step} a chat an older Orca saved failed`,
    sessionId,
    error
  )
}

/** One lock per chat, shared by background work and opens; promotion wakes a paused conversion. */
export class JournalSqlConversions {
  private readonly pending = new Map<string, Conversion>()
  private readonly ready = new Map<string, string>()
  private readonly storage: JournalConversionStorageBudget
  private retryAt = 0
  private retryDelay = 60_000
  private closed = false

  constructor(
    private readonly writer: Pick<JournalSqlOwner, 'maintain'>,
    private readonly readers: Pick<
      JournalSqlReaderPool,
      'importState' | 'prepareConversion' | 'database' | 'compareLegacyChat' | 'conversionStorage'
    >,
    private readonly waitForIdle: (promotion: AbortSignal) => Promise<void>
  ) {
    this.storage = new JournalConversionStorageBudget(readers)
  }

  /** Converted chats an older Orca may have continued, compared before idle conversion. */
  compareLegacyChats(boundary: () => Promise<boolean>): Promise<void> {
    return compareJournalLegacyChatsWhenIdle(
      this.writer,
      this.readers,
      boundary,
      () => this.closed,
      (error, sessionId) => warnLegacy('comparing', sessionId, error)
    ).catch((error: unknown) =>
      console.warn('[agent-session-journal] comparing chats an older Orca saved stopped', error)
    )
  }

  async ensure(
    sessionId: string,
    foreground = true,
    authority?: JournalRetirementAuthority
  ): Promise<string | null> {
    authority?.signal.throwIfAborted()
    if (this.closed) {
      throw new Error('journal conversions are closed')
    }
    const ready = this.ready.get(sessionId)
    if (ready !== undefined) {
      return ready
    }
    const pending = this.pending.get(sessionId)
    if (pending) {
      if (foreground) {
        pending.promotion.abort()
        if (!authority && pending.retirement) {
          try {
            return await pending.result
          } catch (error) {
            if (!(error instanceof JournalRetirementCancelledError)) {
              throw error
            }
            // The pending entry has settled, so the ordinary importer can discard any partial copy.
            return this.ensure(sessionId)
          }
        }
      }
      return authority && !pending.retirement
        ? waitForPromiseWithSignal(pending.result, authority.signal)
        : pending.result
    }
    if (!foreground && this.deferred()) {
      throw new JournalConversionStorageError()
    }
    const promotion = new AbortController()
    if (foreground) {
      promotion.abort()
    }
    const result = this.convert(sessionId, promotion.signal, authority)
      .then((epoch) => {
        this.storage.completed(sessionId)
        if (epoch !== null) {
          this.rememberReady(sessionId, epoch)
        }
        return epoch
      })
      .catch((error: unknown) => {
        if (error instanceof JournalRetirementCancelledError) {
          throw error
        }
        const full = isJournalConversionStorageError(error)
          ? !error.skipped
          : storageCapacityErrorCode(error) !== null
        if (!foreground && full) {
          // Low space, or a write the disk refused, ends the whole background pass until the backoff ends.
          this.deferPass()
        } else {
          this.storage.failed(sessionId, error)
        }
        this.noteCopyFailure(sessionId, error, authority)
        throw error
      })
      .finally(() => {
        this.pending.delete(sessionId)
      })
    this.pending.set(sessionId, { promotion, result, retirement: authority !== undefined })
    return result
  }

  /** Whether background conversion waits out a storage backoff. */
  deferred(): boolean {
    return performance.now() < this.retryAt
  }

  /** True once after a storage backoff ends, so idle conversion runs again. */
  resumed(): boolean {
    const resumed = this.retryAt > 0 && !this.deferred()
    if (resumed) {
      this.retryAt = 0
    }
    return resumed
  }

  /** A background pass that reached its end starts the next backoff from a minute again. */
  passCompleted(): void {
    this.retryDelay = 60_000
  }

  /** A pass that skipped chats runs again on the backoff, so they're retried this session. */
  deferPass(): void {
    this.retryAt = performance.now() + this.retryDelay
    this.retryDelay = Math.min(this.retryDelay * 2, 60 * 60_000)
  }

  /** A copy whose original content can't convert or fit a reply is left to an open, never to a quit's rejection. */
  private noteCopyFailure(
    sessionId: string,
    error: unknown,
    authority?: JournalRetirementAuthority
  ): void {
    if (
      this.closed ||
      authority?.signal.aborted ||
      !(isJournalSqlSourceContentFailure(error) || isJournalReaderReplyLimitFailure(error))
    ) {
      return
    }
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 500)
    void this.writer
      .maintain({ kind: 'legacy-copy-failed', sessionId, error: message }, authority?.permit)
      .catch((failure: unknown) => {
        if (!(failure instanceof JournalRetirementCancelledError)) {
          warnLegacy('recording', sessionId, failure)
        }
      })
  }

  /** A ready physical epoch survives context changes for the lifetime of the database owner. */
  rememberReady(sessionId: string, epoch: string): void {
    this.ready.set(sessionId, epoch)
  }

  async close(): Promise<void> {
    this.closed = true
    for (const { promotion } of this.pending.values()) {
      promotion.abort()
    }
    await Promise.allSettled([...this.pending.values()].map(({ result }) => result))
    this.ready.clear()
  }

  private async boundary(promotion: AbortSignal, cancellation?: AbortSignal): Promise<void> {
    cancellation?.throwIfAborted()
    if (!promotion.aborted) {
      try {
        await this.waitForIdle(
          cancellation ? AbortSignal.any([promotion, cancellation]) : promotion
        )
      } catch (error) {
        cancellation?.throwIfAborted()
        if (!promotion.aborted) {
          throw error
        }
      }
    }
    cancellation?.throwIfAborted()
    if (this.closed) {
      throw new Error('journal conversions are closed')
    }
    await setImmediate()
    cancellation?.throwIfAborted()
  }

  private async convert(
    sessionId: string,
    promotion: AbortSignal,
    authority?: JournalRetirementAuthority
  ): Promise<string | null> {
    const cancellation = authority?.signal
    const permit = authority?.permit
    await this.boundary(promotion, cancellation)
    const state = await this.readers.importState(sessionId)
    cancellation?.throwIfAborted()
    if (state.state === 'ready') {
      return state.epoch
    }
    for (;;) {
      await this.boundary(promotion, cancellation)
      const discarded = await this.writer.maintain({ kind: 'import-discard', sessionId }, permit)
      cancellation?.throwIfAborted()
      if (
        !discarded ||
        typeof discarded !== 'object' ||
        !('more' in discarded) ||
        !('epoch' in discarded)
      ) {
        throw new Error('journal writer returned no import discard result')
      }
      if (discarded.epoch !== null) {
        return discarded.epoch
      }
      if (!discarded.more) {
        break
      }
    }
    // A chat deleted since it was listed (during a backoff, say) has no row left: never re-import it.
    const listed = await this.readers.database({ kind: 'chat-exists', sessionId })
    cancellation?.throwIfAborted()
    if (listed.kind !== 'chat-exists' || !listed.exists) {
      return null
    }
    // Measured only for a chat that still converts, so ready chats never read their rows.
    // The estimate is a hint: a chat it doesn't fit is skipped, and only a full disk ends the pass.
    const started = await this.storage.room(promotion, sessionId)
    cancellation?.throwIfAborted()
    if (started.full || started.low) {
      throw new JournalConversionStorageError(!started.full, started.needed)
    }
    await this.boundary(promotion, cancellation)
    const reader = await this.readers.prepareConversion(sessionId)
    if (!reader) {
      cancellation?.throwIfAborted()
      return null
    }
    try {
      cancellation?.throwIfAborted()
      const { header } = reader
      for (;;) {
        await this.boundary(promotion, cancellation)
        const now = await this.storage.room(promotion)
        cancellation?.throwIfAborted()
        if (now.low) {
          this.storage.stopped(sessionId, started.free, now.free)
          throw new JournalConversionStorageError()
        }
        const page = await reader.next()
        cancellation?.throwIfAborted()
        if (!page) {
          break
        }
        // A chat already ready keeps its rows; the frozen source never replaces them.
        const imported = await this.writer.maintain(
          { kind: 'import-page', target: header, page },
          permit
        )
        cancellation?.throwIfAborted()
        if (!imported) {
          break
        }
      }
      await this.boundary(promotion, cancellation)
      const epoch = await this.writer.maintain({ kind: 'import-finish', header }, permit)
      if (typeof epoch !== 'string') {
        throw new Error('journal writer returned no imported epoch')
      }
      return epoch
    } finally {
      await reader.close()
    }
  }
}
