import { isDiskAlmostFull } from '../../../shared/diagnostics/perf-notice-signals'
import type { JournalSqlReaderPool } from './journal-sql-reader-pool'

const CONVERSION_EXPANSION = 1.5

export class JournalConversionStorageError extends Error {
  /** `skipped` for one chat whose estimate (`needed` bytes) doesn't fit: the pass goes on. */
  constructor(
    readonly skipped = false,
    readonly needed = 0
  ) {
    super('journal conversion deferred for storage')
    this.name = 'JournalConversionStorageError'
  }
}

export function isJournalConversionStorageError(
  error: unknown
): error is JournalConversionStorageError {
  return error instanceof JournalConversionStorageError
}

type ChatSize = { sizedAt: string; measured: number; used: number }

export class JournalConversionStorageBudget {
  // A deferred chat's size, kept until its original changes, so a retry only measures free space.
  // `used` is a stopped attempt's requirement, growing with each stop.
  private readonly sizes = new Map<string, ChatSize>()
  // The last two chats skipped keep their size: each retry (the pass's, the cleanup proof's)
  // stops at one, so it isn't sized again while unchanged.
  private readonly skippedSizes = new Map<string, ChatSize>()

  constructor(private readonly readers: Pick<JournalSqlReaderPool, 'conversionStorage'>) {}

  completed(sessionId: string): void {
    this.sizes.delete(sessionId)
    this.skippedSizes.delete(sessionId)
  }

  failed(sessionId: string, error: unknown): void {
    if (!isJournalConversionStorageError(error) || !this.sizes.get(sessionId)?.used) {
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
  }

  stopped(sessionId: string, startedFree: number, free: number): void {
    // The next try needs what this one used, or twice the last requirement, whichever is
    // more: repeats grow until there is room for the whole chat, or stop.
    const sized = this.sizes.get(sessionId)
    if (sized) {
      const required = Math.max(sized.measured, sized.used)
      // At most the room it started with, since other programs share the free space.
      const used = Math.min(Math.max(startedFree - free, 2 * required), startedFree)
      this.sizes.set(sessionId, { ...sized, used })
    }
  }

  /** Free bytes, and whether background work must stop: below the floor plus this chat's estimate. */
  async room(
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
