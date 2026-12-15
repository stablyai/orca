import type { HostUsageLimitCut } from './structured-agent-session-usage-limit-chain'
import type { StructuredAgentSessionHostDeps as HostDeps } from '../host/structured-agent-session-host-types'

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
  /** The cut with a switch standing in for its unknown reset (UsageLimitAccountHolds). */
  switchReset: (id: string, cut: HostUsageLimitCut) => HostUsageLimitCut
}

/** The cuts of chats that aren't loaded, read from history a few per pass. */
export class UsageLimitColdCuts {
  private readonly cuts = new Map<string, HostUsageLimitCut | null>()
  /** Unopened chats already classified as candidates, drained three per pass without re-querying. */
  private readonly candidates = new Set<string>()
  /** Unopened chats whose cold read threw; skipped until hidden/shown (retain) or opened (forget). */
  private readonly failures = new Set<string>()
  /** Chats whose sweep read threw, so each failure is logged once rather than every pass. */
  private readonly sweepFailures = new Set<string>()
  private candidateQueryFailed = false
  private clearGeneration = 0
  private readonly activeReads = new Set<Set<string>>()

  constructor(private readonly deps: Deps) {}

  get size(): number {
    return this.cuts.size + this.candidates.size + this.failures.size
  }

  has(id: string): boolean {
    return this.cuts.has(id)
  }

  /** Unopened chats cached with a non-null usage-limit cut (including pre-reads via disposition). */
  cutIds = (): string[] => [...this.cuts].flatMap(([id, cut]) => (cut !== null ? [id] : []))

  /** The cut as the journal stands now, with a switch standing in for an unknown reset. */
  async read(id: string, cold = false): Promise<HostUsageLimitCut | null> {
    const cut = await this.readJournal(id, cold)
    return cut && this.deps.switchReset(id, cut)
  }

  /** The sweep reads the journal's own cut: it attributes the chat before a switch can stand in. */
  private async readJournal(id: string, cold = false): Promise<HostUsageLimitCut | null> {
    if (this.deps.sessions.has(id)) {
      this.cuts.delete(id)
      this.candidates.delete(id)
      return this.deps.readLoadedCut(id)
    }
    if (!this.cuts.has(id) && cold) {
      const clearGen = this.clearGeneration
      const forgotten = new Set<string>()
      this.activeReads.add(forgotten)
      try {
        const cut = await this.deps.readSavedCut(id)
        if (clearGen !== this.clearGeneration || forgotten.has(id)) {
          return null
        }
        if (!this.deps.sessions.has(id)) {
          this.cuts.set(id, cut)
          this.candidates.delete(id)
          this.failures.delete(id)
        }
        return cut
      } finally {
        this.activeReads.delete(forgotten)
      }
    }
    return this.cuts.get(id) ?? null
  }

  /** One chat that can't be read (a corrupt journal) is skipped this pass instead of failing it. */
  async readForSweep(id: string): Promise<HostUsageLimitCut | null | 'unreadable'> {
    try {
      const cut = await this.readJournal(id)
      this.sweepFailures.delete(id)
      return cut
    } catch (error) {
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
  async readUnread(visible: readonly string[]): Promise<void> {
    const unread = visible.filter(
      (id) => !this.deps.sessions.has(id) && !this.cuts.has(id) && !this.failures.has(id)
    )
    if (unread.length === 0) {
      return
    }
    const clearGen = this.clearGeneration
    const forgotten = new Set<string>()
    this.activeReads.add(forgotten)
    try {
      const unclassified = unread.filter((id) => !this.candidates.has(id))
      let useAllUnread = !this.deps.readUsageLimitCandidates
      if (unclassified.length > 0 && this.deps.readUsageLimitCandidates) {
        try {
          const result = await this.deps.readUsageLimitCandidates(unclassified)
          if (clearGen !== this.clearGeneration) {
            return
          }
          this.candidateQueryFailed = false
          if (result === null) {
            for (const id of unclassified) {
              if (
                !forgotten.has(id) &&
                !this.deps.sessions.has(id) &&
                !this.cuts.has(id) &&
                !this.failures.has(id)
              ) {
                this.candidates.add(id)
              }
            }
          } else {
            const matched = new Set(result)
            for (const id of unclassified) {
              if (
                forgotten.has(id) ||
                this.deps.sessions.has(id) ||
                this.cuts.has(id) ||
                this.failures.has(id)
              ) {
                continue
              }
              if (matched.has(id)) {
                this.candidates.add(id)
              } else {
                this.cuts.set(id, null)
              }
            }
          }
        } catch (error) {
          if (clearGen !== this.clearGeneration) {
            return
          }
          useAllUnread = true
          if (!this.candidateQueryFailed) {
            this.candidateQueryFailed = true
            this.deps.logger.warn('usage-limit continue could not filter unread chats', {
              scope: 'usage-limit-continue',
              error
            })
          }
        }
      }
      const toRead = useAllUnread ? unread : unread.filter((id) => this.candidates.has(id))
      for (const id of toRead.slice(0, 3)) {
        if (clearGen !== this.clearGeneration) {
          return
        }
        if (
          forgotten.has(id) ||
          this.deps.sessions.has(id) ||
          this.cuts.has(id) ||
          this.failures.has(id)
        ) {
          continue
        }
        try {
          await this.readJournal(id, true)
        } catch (error) {
          if (clearGen !== this.clearGeneration || forgotten.has(id)) {
            continue
          }
          this.candidates.delete(id)
          if (!this.failures.has(id)) {
            this.deps.logger.warn('usage-limit continue could not read a chat', {
              scope: 'usage-limit-continue',
              sessionId: id,
              error
            })
          }
          this.failures.add(id)
        }
      }
    } finally {
      this.activeReads.delete(forgotten)
    }
  }

  retain(shown: ReadonlySet<string>): void {
    for (const cache of [this.cuts, this.candidates, this.failures]) {
      for (const id of cache.keys()) {
        if (!shown.has(id)) {
          cache.delete(id)
        }
      }
    }
    // Loaded chats are still swept while hidden; logging their failure once must survive that.
    for (const id of this.sweepFailures) {
      if (!shown.has(id) && !this.deps.sessions.has(id)) {
        this.sweepFailures.delete(id)
      }
    }
  }

  forget(id: string): void {
    for (const forgotten of this.activeReads) {
      forgotten.add(id)
    }
    this.cuts.delete(id)
    this.candidates.delete(id)
    this.failures.delete(id)
    this.sweepFailures.delete(id)
  }

  clear(): void {
    this.clearGeneration += 1
    this.candidateQueryFailed = false
    this.cuts.clear()
    this.candidates.clear()
    this.failures.clear()
    this.sweepFailures.clear()
  }
}
