import { setImmediate } from 'node:timers/promises'
import type { JournalSqlOwner } from '../journal-sql-owner'
import type { JournalSqlReaderPool } from '../journal-sql-reader-pool'
import { compareJournalLegacyChatsWhenIdle } from './journal-sql-legacy-compares'
import { isJournalSqlSourceContentFailure } from '../journal-sql-failure'
import { isJournalReaderReplyLimitFailure } from '../sql-reader/journal-sql-reader-reply-limit'
import { isDiskAlmostFull } from '#shared/diagnostics/perf-notice-signals'
import { storageCapacityErrorCode } from '#shared/errors/storage-capacity-error'
import { isSqliteReadOnly } from '../../../sqlite/sqlite-read-failure'
import { errorMessage } from '#shared/errors/error-message'
import {
  isJournalConversionStorageError,
  JournalConversionStorageError
} from './journal-conversion-storage-error'

const CONVERSION_EXPANSION = 1.5

/** What idle maintenance drives: conversions, and the storage backoff that pauses them. */
export type JournalBackgroundConversions = Pick<
  JournalSqlConversions,
  | 'ensure'
  | 'rememberListedHead'
  | 'importGeneration'
  | 'compareLegacyChats'
  | 'deferred'
  | 'resumed'
  | 'passCompleted'
  | 'deferPass'
>

type ChatSize = { sizedAt: string; measured: number; used: number }

type Conversion = { promotion: AbortController; result: Promise<string | null> }

function warnLegacy(step: string, sessionId: string, error: unknown): void {
  const message = `[agent-session-journal] ${step} a chat an older Orca saved failed`
  console.warn(message, sessionId, error)
}

/** One lock per chat, shared by background work and opens; promotion wakes a paused conversion. */
export class JournalSqlConversions {
  lockedForMove?: (sessionId: string) => boolean
  private readonly pending = new Map<string, Conversion>()
  private readonly ready = new Map<string, string>()
  importGeneration = 0
  // A deferred chat's size, kept until its original changes, so a retry only measures free space.
  // `used` is a stopped attempt's requirement, growing with each stop.
  private readonly sizes = new Map<string, ChatSize>()
  // The last two chats skipped keep their size: each retry (the pass's, the cleanup proof's)
  // stops at one, so it isn't sized again while unchanged.
  private readonly skippedSizes = new Map<string, ChatSize>()
  private retryAt = 0
  private retryDelay = 60_000
  private closed = false
  private readonly copiedListeners = new Set<(sessionId: string) => void>()

  constructor(
    private readonly writer: Pick<JournalSqlOwner, 'maintain'>,
    private readonly readers: Pick<
      JournalSqlReaderPool,
      'importState' | 'prepareConversion' | 'database' | 'compareLegacyChat' | 'conversionStorage'
    >,
    private readonly waitForIdle: (promotion: AbortSignal) => Promise<void>
  ) {}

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

  async ensure(sessionId: string, foreground = true): Promise<string | null> {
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
      }
      return pending.result
    }
    if (!foreground && this.deferred()) {
      throw new JournalConversionStorageError()
    }
    const promotion = new AbortController()
    if (foreground) {
      promotion.abort()
    }
    const result = this.convert(sessionId, promotion.signal)
      .then((epoch) => this.recordCopy(sessionId, epoch))
      .catch((error: unknown) => {
        const full = isJournalConversionStorageError(error)
          ? !error.skipped
          : storageCapacityErrorCode(error) !== null || isSqliteReadOnly(error)
        if (!foreground && full) {
          // Low space, or a write the disk refused, ends the whole background pass until the backoff ends.
          this.deferPass()
        } else if (!isJournalConversionStorageError(error) || !this.sizes.get(sessionId)?.used) {
          // Other skipped chats are measured again when retried; only a stopped attempt's usage stays.
          const sized = this.sizes.get(sessionId)
          if (sized && isJournalConversionStorageError(error)) {
            this.skippedSizes.delete(sessionId)
            this.skippedSizes.set(sessionId, sized)
            if (this.skippedSizes.size > 2) {
              this.skippedSizes.delete(this.skippedSizes.keys().next().value!)
            }
          }
          this.sizes.delete(sessionId)
        }
        this.noteCopyFailure(sessionId, error)
        throw error
      })
      .finally(() => {
        this.pending.delete(sessionId)
      })
    this.pending.set(sessionId, { promotion, result })
    return result
  }

  /** A foreground open or fork may already have a newer head. Join an in-flight copy as usual. */
  rememberListedHead(sessionId: string, epoch: string): boolean {
    if (this.closed || this.pending.has(sessionId)) {
      return false
    }
    if (!this.ready.has(sessionId)) {
      this.recordCopy(sessionId, epoch)
    }
    return true
  }

  private recordCopy(sessionId: string, epoch: string | null): string | null {
    this.sizes.delete(sessionId)
    this.skippedSizes.delete(sessionId)
    if (epoch !== null) {
      this.rememberReady(sessionId, epoch)
    }
    for (const listener of this.copiedListeners) {
      listener(sessionId)
    }
    return epoch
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
  private noteCopyFailure(sessionId: string, error: unknown): void {
    if (
      this.closed ||
      !(isJournalSqlSourceContentFailure(error) || isJournalReaderReplyLimitFailure(error))
    ) {
      return
    }
    void this.writer
      .maintain({ kind: 'legacy-copy-failed', sessionId, error: errorMessage(error).slice(0, 500) })
      .catch((failure: unknown) => warnLegacy('recording', sessionId, failure))
  }

  /** Told each chat an older Orca saved once its copy is done, so work waiting on it needn't poll. */
  onCopied(listener: (sessionId: string) => void): () => void {
    this.copiedListeners.add(listener)
    return () => this.copiedListeners.delete(listener)
  }

  /** A ready physical epoch survives context changes for the lifetime of the database owner. */
  rememberReady(sessionId: string, epoch: string): void {
    this.ready.set(sessionId, epoch)
  }

  forgetReady(sessionId: string): void {
    this.ready.delete(sessionId)
  }

  async close(): Promise<void> {
    this.closed = true
    for (const { promotion } of this.pending.values()) {
      promotion.abort()
    }
    await Promise.allSettled([...this.pending.values()].map(({ result }) => result))
    this.ready.clear()
  }

  private async boundary(promotion: AbortSignal): Promise<void> {
    if (!promotion.aborted) {
      try {
        await this.waitForIdle(promotion)
      } catch (error) {
        if (!promotion.aborted) {
          throw error
        }
      }
    }
    if (this.closed) {
      throw new Error('journal conversions are closed')
    }
    await setImmediate()
  }

  private async convert(sessionId: string, promotion: AbortSignal): Promise<string | null> {
    await this.boundary(promotion)
    const state = await this.readers.importState(sessionId)
    if (state.state === 'ready') {
      return state.epoch
    }
    if (this.lockedForMove?.(sessionId)) {
      throw new Error('Cannot convert the history of a read-only chat')
    }
    for (;;) {
      await this.boundary(promotion)
      const discarded = await this.writer.maintain({ kind: 'import-discard', sessionId })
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
    if (listed.kind !== 'chat-exists' || !listed.exists) {
      return null
    }
    // Measured only for a chat that still converts, so ready chats never read their rows.
    // The estimate is a hint: a chat it doesn't fit is skipped, and only a full disk ends the pass.
    const started = await this.room(promotion, sessionId)
    if (started.full || started.low) {
      throw new JournalConversionStorageError(!started.full, started.needed)
    }
    await this.boundary(promotion)
    const reader = await this.readers.prepareConversion(sessionId)
    if (!reader) {
      return null
    }
    try {
      const { header } = reader
      for (;;) {
        await this.boundary(promotion)
        const now = await this.room(promotion)
        if (now.low) {
          // The next try needs what this one used, or twice the last requirement, whichever is
          // more: repeats grow until there is room for the whole chat, or stop.
          const sized = this.sizes.get(sessionId)
          if (sized) {
            const required = Math.max(sized.measured, sized.used)
            // At most the room it started with, since other programs share the free space.
            const used = Math.min(Math.max(started.free - now.free, 2 * required), started.free)
            this.sizes.set(sessionId, { ...sized, used })
          }
          throw new JournalConversionStorageError()
        }
        const page = await reader.next()
        if (!page) {
          break
        }
        // A chat already ready keeps its rows; the frozen source never replaces them.
        if (!(await this.writer.maintain({ kind: 'import-page', target: header, page }))) {
          break
        }
      }
      await this.boundary(promotion)
      const epoch = await this.writer.maintain({ kind: 'import-finish', header })
      if (typeof epoch !== 'string') {
        throw new Error('journal writer returned no imported epoch')
      }
      this.importGeneration++
      return epoch
    } finally {
      await reader.close()
    }
  }

  /** Free bytes, and whether background work must stop: below the floor plus this chat's estimate. */
  private async room(
    promotion: AbortSignal,
    sessionId?: string
  ): Promise<{ free: number; low: boolean; full: boolean; needed: number }> {
    const open = { free: Infinity, low: false, full: false, needed: 0 }
    if (promotion.aborted) {
      return open
    }
    let sized = sessionId === undefined ? undefined : this.sizes.get(sessionId)
    if (sessionId !== undefined && !sized) {
      // A kept size comes back as the chat's entry, so a stop records its requirement as usual.
      sized = this.skippedSizes.get(sessionId)
      if (sized) {
        this.sizes.set(sessionId, sized)
      }
    }
    const storage = await this.storage(sessionId, sized?.sizedAt).catch((error: unknown) => {
      if (promotion.aborted) {
        return null
      }
      throw error
    })
    if (!storage || promotion.aborted) {
      return open
    }
    const measured =
      storage.remainingBytes ??
      (storage.sizedAt !== undefined && storage.sizedAt === sized?.sizedAt
        ? sized.measured
        : Infinity)
    const used = sized?.used ?? 0
    if (sessionId !== undefined && storage.remainingBytes !== undefined && storage.sizedAt) {
      this.sizes.set(sessionId, { sizedAt: storage.sizedAt, measured, used })
    }
    const needed = sessionId === undefined ? 0 : Math.max(measured, used) * CONVERSION_EXPANSION
    const low = isDiskAlmostFull({ ...storage, freeBytes: storage.freeBytes - needed })
    return { free: storage.freeBytes, low, full: isDiskAlmostFull(storage), needed }
  }

  /** Only a failed space measure defers; a damaged or missing original keeps its own failure. */
  private async storage(sessionId?: string, sizedAt?: string) {
    const storage = await this.readers.conversionStorage(sessionId, sizedAt)
    if (!storage) {
      throw new JournalConversionStorageError()
    }
    return storage
  }
}
