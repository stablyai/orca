import { noteCodexRefusal } from '../../../codex/structured/catalog/codex-refill-events'
import type { HostUsageLimitCut } from './structured-agent-session-usage-limit-chain'
import type { StructuredAgentSessionHostDeps as HostDeps } from '../host/structured-agent-session-host-types'
import * as retryPolicy from './structured-agent-session-recovery-retry'

export type UsageLimitCutReads = {
  sessions: ReadonlyMap<string, unknown>
  /** Reads an unopened chat's saved cut; history-sized, so the sweep budgets it. */
  readSavedCut: (id: string) => Promise<HostUsageLimitCut | null>
  /** Filters unopened chats to unmigrated ones or those with a usage-limit status row; null when unindexed. */
  readUsageLimitCandidates?: (sessionIds: readonly string[]) => Promise<readonly string[] | null>
  readLoadedCut: (id: string) => Promise<HostUsageLimitCut | null>
  /** Notifies pending recovery work after a local journal read succeeds. */
  onReadSuccess?: () => void
}

type Deps = UsageLimitCutReads & {
  logger: HostDeps['logger']
  now?: () => number
  pool?: (id: string) => string | undefined
  isOpen?: (id: string) => boolean
  /** The cut with a switch standing in for its unknown reset (UsageLimitAccountHolds). */
  switchReset: (id: string, cut: HostUsageLimitCut) => HostUsageLimitCut
}

type PointRetry = retryPolicy.RecoveryRetry & { promoted: boolean }

/** The cuts of chats that aren't loaded, read from history a few per pass. */
export class UsageLimitColdCuts {
  private readonly unknown = new Set<string>(['*'])
  private readonly cuts = new Map<string, HostUsageLimitCut | null | 'damage'>()
  /** Unopened chats already classified as candidates, drained three per pass without re-querying. */
  private readonly candidates = new Set<string>()
  private readonly unpromoted = new Set<string>()
  private readonly delayed = new Map<string, PointRetry>()
  /** Chats whose sweep read threw, so each failure is logged once rather than every pass. */
  private readonly sweepFailures = new Set<string>()
  private filterRetry?: retryPolicy.RecoveryRetry
  private readonly activeReads = new Map<Set<string>, readonly string[]>()
  private readonly points = new Map<string, Promise<HostUsageLimitCut | null>>()

  constructor(private readonly deps: Deps) {}

  // A later cold candidate may contain a newer refusal for the same pool.
  canVerifyRefill(id: string): boolean {
    if (!this.unknown.size) {
      return true
    }
    const pool = this.deps.pool?.(id)
    return !!pool && pool !== '*' && !this.unknown.has('*') && !this.unknown.has(pool)
  }

  private markUnknown(id: string): void {
    const pool = this.deps.pool?.(id)
    if (pool) {
      this.unknown.add(pool)
    }
  }

  private now = () => (this.deps.now ?? Date.now)()

  private promoteRetries(): void {
    for (const id of this.unpromoted) {
      const retry = this.delayed.get(id)
      if (retry && !this.candidates.has(id) && !this.points.has(id)) {
        retry.promoted = true
        retry.due = Math.min(retry.due, this.now())
      }
    }
    this.unpromoted.clear()
    this.deps.onReadSuccess?.()
  }

  has(id: string): boolean {
    return this.cuts.has(id) && this.cuts.get(id) !== 'damage'
  }

  /** The cut as the journal stands now, with a switch standing in for an unknown reset. */
  async read(id: string, cold = false): Promise<HostUsageLimitCut | null> {
    const cut = await this.readJournal(id, cold)
    return cut && this.deps.switchReset(id, cut)
  }

  isReady = (id: string) => this.candidates.has(id)

  private isOpen = (id: string) => this.deps.isOpen?.(id) ?? true

  private readJournal(id: string, cold: boolean, sweep = false): Promise<HostUsageLimitCut | null> {
    const loaded = this.deps.sessions.has(id)
    if (!loaded && (this.cuts.has(id) || !cold)) {
      const cut = this.cuts.get(id)
      return Promise.resolve(cut === 'damage' ? null : (cut ?? null))
    }
    const retry = loaded ? undefined : this.delayed.get(id)
    const existing = this.points.get(id)
    if (existing || (sweep && retry && retry.due > this.now())) {
      return existing ?? Promise.resolve(null)
    }
    const session = this.deps.sessions.get(id)
    const shown = this.isOpen(id)
    const current = () =>
      this.points.get(id) === read &&
      this.deps.sessions.has(id) === loaded &&
      this.deps.sessions.get(id) === session &&
      (loaded || !shown || this.isOpen(id))
    this.candidates.delete(id)
    this.delayed.delete(id)
    this.unpromoted.delete(id)
    const read = Promise.resolve().then(async () => {
      try {
        if (!current()) {
          return null
        }
        const cut = await (loaded ? this.deps.readLoadedCut(id) : this.deps.readSavedCut(id))
        if (!current()) {
          return null
        }
        if (cut) {
          noteCodexRefusal(cut, cut.turnEndedAt)
        }
        if (!loaded && shown) {
          this.cuts.set(id, cut)
        }
        this.sweepFailures.delete(id)
        this.promoteRetries()
        return cut
      } catch (error) {
        if (!current()) {
          return null
        }
        if (loaded) {
          throw error
        }
        if (retryPolicy.isPermanentJournalFailure(error)) {
          this.cuts.set(id, 'damage')
        } else {
          const promoted = retry?.promoted ?? false
          this.delayed.set(id, { ...retryPolicy.deferRecovery(this.now(), retry), promoted })
          if (!promoted) {
            this.unpromoted.add(id)
          }
        }
        throw error
      } finally {
        if (this.points.get(id) === read) {
          this.points.delete(id)
        }
      }
    })
    this.points.set(id, read)
    return read
  }

  /** One chat that can't be read (a corrupt journal) is skipped this pass instead of failing it. */
  async readForSweep(id: string, cold = false): Promise<HostUsageLimitCut | null | 'unreadable'> {
    try {
      return await this.readJournal(id, cold, true)
    } catch (error) {
      this.markUnknown(id)
      if (!this.sweepFailures.has(id)) {
        this.sweepFailures.add(id)
        this.deps.logger.warn('usage-limit continue could not read a chat', {
          scope: 'usage-limit-continue',
          sessionId: id,
          error
        })
      }
      return 'unreadable'
    }
  }

  /** Classifies newly unread chats once via an indexed query, then drains candidates three per pass. */
  async readUnread(visible: readonly string[], recovered?: ReadonlySet<string>): Promise<void> {
    const forgotten = new Set<string>()
    this.activeReads.set(forgotten, visible)
    const unread = (id: string) =>
      this.activeReads.has(forgotten) &&
      !forgotten.has(id) &&
      this.isOpen(id) &&
      !this.deps.sessions.has(id) &&
      !this.cuts.has(id) &&
      !this.points.has(id)
    const now = this.now()
    try {
      this.delayed.forEach((retry, id) => {
        if (retry.due <= now && unread(id)) {
          this.candidates.add(id)
        }
      })
      recovered?.forEach((id) => {
        if (unread(id) && !this.delayed.has(id)) {
          this.candidates.add(id)
        }
      })
      const unclassified = visible.filter(
        (id) => unread(id) && !this.candidates.has(id) && !this.delayed.has(id)
      )
      const filter = this.deps.readUsageLimitCandidates
      if (filter && unclassified.length && (!this.filterRetry || this.filterRetry.due <= now)) {
        try {
          const result = await filter(unclassified)
          if (unclassified.some(unread)) {
            this.filterRetry = undefined
            this.promoteRetries()
            const matched = result && new Set(result)
            for (const id of unclassified) {
              if (!unread(id) || this.delayed.has(id)) {
                continue
              }
              if (matched?.has(id) !== false) {
                this.candidates.add(id)
              } else {
                this.cuts.set(id, null)
              }
            }
          }
        } catch (error) {
          if (unclassified.some(unread)) {
            if (!this.filterRetry) {
              this.deps.logger.warn('usage-limit continue could not filter unread chats', {
                scope: 'usage-limit-continue',
                error
              })
            }
            this.filterRetry = retryPolicy.deferRecovery(this.now(), this.filterRetry)
          }
        }
      }
      let remaining = 3
      const fallback = !filter || this.filterRetry ? unclassified : []
      for (const id of [...this.candidates, ...fallback]) {
        if (unread(id)) {
          await this.readForSweep(id, true)
          if (--remaining === 0) {
            break
          }
        }
      }
    } finally {
      if (!recovered) {
        this.unknown.clear()
        for (const id of visible) {
          if (
            !this.deps.sessions.has(id) &&
            (!this.cuts.has(id) || this.cuts.get(id) === 'damage')
          ) {
            this.markUnknown(id)
          }
        }
      }
      this.activeReads.delete(forgotten)
    }
  }

  retain(shown: ReadonlySet<string>): void {
    for (const [forgotten, ids] of this.activeReads) {
      for (const id of ids) {
        if (!shown.has(id)) {
          forgotten.add(id)
        }
      }
    }
    for (const cache of this.caches) {
      for (const id of cache.keys()) {
        if (!shown.has(id) && !this.deps.sessions.has(id)) {
          this.forget(id)
        }
      }
    }
  }

  forget(id: string): void {
    this.activeReads.forEach((_ids, forgotten) => forgotten.add(id))
    this.caches.forEach((cache) => cache.delete(id))
  }

  private readonly caches = [
    this.cuts,
    this.candidates,
    this.delayed,
    this.unpromoted,
    this.sweepFailures,
    this.points
  ]

  clear(): void {
    this.unknown.clear()
    this.unknown.add('*')
    this.activeReads.clear()
    this.filterRetry = undefined
    this.caches.forEach((cache) => cache.clear())
  }
}
