import type { HostUsageLimitCut } from './structured-agent-session-usage-limit-chain'
import type { StructuredAgentSessionHostDeps as HostDeps } from '../host/structured-agent-session-host-types'

import {
  deferRecovery,
  isPermanentJournalFailure,
  type RecoveryRetry
} from './structured-agent-session-recovery-retry'

export type UsageLimitCutReads = {
  sessions: ReadonlyMap<string, unknown>
  /** Reads an unopened chat's saved cut; history-sized, so the sweep budgets it. */
  readSavedCut: (id: string) => Promise<HostUsageLimitCut | null>
  /** Filters unopened chats to unmigrated ones or those with a usage-limit status row; null when unindexed. */
  readUsageLimitCandidates?: (sessionIds: readonly string[]) => Promise<readonly string[] | null>
  readLoadedCut: (id: string) => Promise<HostUsageLimitCut | null>
}

type Deps = UsageLimitCutReads & {
  logger: HostDeps['logger']
  now?: () => number
  isOpen?: (id: string) => boolean
  /** The cut with a switch standing in for its unknown reset (UsageLimitAccountHolds). */
  switchReset: (id: string, cut: HostUsageLimitCut) => HostUsageLimitCut
}

type PointRetry = RecoveryRetry & { promoted: boolean }

export class UsageLimitColdCuts {
  private readonly cuts = new Map<string, HostUsageLimitCut | null | 'damage'>()
  private readonly candidates = new Set<string>()
  private readonly delayed = new Map<string, PointRetry>()
  private readonly sweepFailures = new Set<string>()
  private filterRetry?: RecoveryRetry
  private clearGeneration = 0
  private readonly activeReads = new Map<Set<string>, ReadonlySet<string>>()
  private readonly points = new Map<string, Promise<HostUsageLimitCut | null>>()

  constructor(private readonly deps: Deps) {}

  private now = () => (this.deps.now ?? Date.now)()

  has(id: string): boolean {
    return this.cuts.has(id) && this.cuts.get(id) !== 'damage'
  }

  async read(id: string, cold = false): Promise<HostUsageLimitCut | null> {
    const cut = await this.readJournal(id, cold)
    return cut && this.deps.switchReset(id, cut)
  }

  private promoteRetries(): void {
    const now = this.now()
    for (const [id, retry] of this.delayed) {
      if (!retry.promoted && !this.candidates.has(id) && !this.points.has(id)) {
        retry.promoted = true
        retry.due = Math.min(retry.due, now)
      }
    }
  }

  isReady(id: string): boolean {
    return this.candidates.has(id)
  }

  private watchRead(ids: ReadonlySet<string>) {
    const generation = this.clearGeneration
    const forgotten = new Set<string>()
    this.activeReads.set(forgotten, ids)
    return {
      current: (id: string) => generation === this.clearGeneration && !forgotten.has(id),
      done: () => this.activeReads.delete(forgotten)
    }
  }

  private isOpen = (id: string) => this.deps.isOpen?.(id) ?? true

  private readJournal(id: string, cold: boolean): Promise<HostUsageLimitCut | null> {
    const loaded = this.deps.sessions.has(id)
    if (!loaded && (this.cuts.has(id) || !cold)) {
      const cut = this.cuts.get(id)
      return Promise.resolve(cut === 'damage' ? null : (cut ?? null))
    }
    const retry = this.delayed.get(id)
    const existing = this.points.get(id)
    if (existing || (!loaded && retry && retry.due > this.now())) {
      return existing ?? Promise.resolve(null)
    }
    const session = this.deps.sessions.get(id)
    const shown = this.isOpen(id)
    const watch = this.watchRead(new Set(loaded ? [] : [id]))
    const current = () =>
      watch.current(id) &&
      this.deps.sessions.has(id) === loaded &&
      this.deps.sessions.get(id) === session &&
      (loaded || !shown || this.isOpen(id))
    this.candidates.delete(id)
    const read = Promise.resolve().then(async () => {
      try {
        if (!current()) {
          return null
        }
        const cut = await (loaded ? this.deps.readLoadedCut(id) : this.deps.readSavedCut(id))
        if (!current()) {
          return null
        }
        if (!loaded && shown) {
          this.cuts.set(id, cut)
        }
        this.delayed.delete(id)
        this.sweepFailures.delete(id)
        this.promoteRetries()
        return cut
      } catch (error) {
        if (!current()) {
          return null
        }
        if (!loaded) {
          this.delayed.delete(id)
          if (isPermanentJournalFailure(error)) {
            this.cuts.set(id, 'damage')
          } else {
            this.delayed.set(id, {
              ...deferRecovery(this.now(), retry),
              promoted: retry?.promoted ?? false
            })
          }
        }
        this.warnRead(id, error)
        throw error
      } finally {
        watch.done()
        if (this.points.get(id) === read) {
          this.points.delete(id)
        }
      }
    })
    this.points.set(id, read)
    return read
  }

  private warnRead(id: string, error: unknown): void {
    if (!this.sweepFailures.has(id)) {
      this.sweepFailures.add(id)
      this.deps.logger.warn('usage-limit continue could not read a chat', {
        scope: 'usage-limit-continue',
        sessionId: id,
        error
      })
    }
  }

  readForSweep(id: string, cold = false): Promise<HostUsageLimitCut | null | 'unreadable'> {
    return this.readJournal(id, cold).catch(() => 'unreadable')
  }

  async readUnread(visible: readonly string[], recovered?: ReadonlySet<string>): Promise<void> {
    const read = this.watchRead(new Set(visible))
    const unread = (id: string) =>
      read.current(id) &&
      this.isOpen(id) &&
      !this.deps.sessions.has(id) &&
      !this.cuts.has(id) &&
      !this.points.has(id)
    const now = this.now()
    try {
      for (const [id, retry] of this.delayed) {
        if (retry.due <= now && unread(id)) {
          this.candidates.add(id)
        }
      }
      for (const id of recovered ?? []) {
        if (unread(id) && !this.delayed.has(id)) {
          this.candidates.add(id)
        }
      }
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
            const matches = result && new Set(result)
            for (const id of unclassified.filter(unread)) {
              if (this.delayed.has(id)) {
                continue
              }
              if (!matches || matches.has(id)) {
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
            this.filterRetry = deferRecovery(this.now(), this.filterRetry)
          }
        }
      }

      let remaining = 3
      const fallback = !filter || this.filterRetry ? unclassified : []
      for (const id of [...this.candidates, ...fallback]) {
        if (remaining === 0) {
          break
        }
        if (unread(id)) {
          remaining--
          await this.readForSweep(id, true)
        }
      }
    } finally {
      read.done()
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
    for (const cache of [
      this.cuts,
      this.candidates,
      this.delayed,
      this.points,
      this.sweepFailures
    ]) {
      for (const id of cache.keys()) {
        if (!shown.has(id) && !this.deps.sessions.has(id)) {
          this.forget(id)
        }
      }
    }
  }

  forget(id: string): void {
    for (const forgotten of this.activeReads.keys()) {
      forgotten.add(id)
    }
    this.cuts.delete(id)
    this.candidates.delete(id)
    this.delayed.delete(id)
    this.sweepFailures.delete(id)
    this.points.delete(id)
  }

  clear(): void {
    this.clearGeneration++
    this.filterRetry = undefined
    this.cuts.clear()
    this.candidates.clear()
    this.delayed.clear()
    this.sweepFailures.clear()
    this.points.clear()
  }
}
