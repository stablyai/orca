import type { HostUsageLimitCut } from './structured-agent-session-usage-limit-chain'
import type { StructuredAgentSessionHostDeps as HostDeps } from '../host/structured-agent-session-host-types'

export type UsageLimitCutReads = {
  sessions: ReadonlyMap<string, unknown>
  /** Reads an unopened chat's saved cut; history-sized, so the sweep budgets it. */
  readSavedCut: (id: string) => Promise<HostUsageLimitCut | null>
  /** Filters unopened chats to unmigrated ones or those with a usage-limit status row. */
  readUsageLimitCandidates?: (sessionIds: readonly string[]) => Promise<readonly string[]>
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
  /** Unopened chats whose cold read threw; skipped until hidden/shown (retain) or opened (forget). */
  private readonly failures = new Set<string>()
  /** Chats whose sweep read threw, so each failure is logged once rather than every pass. */
  private readonly sweepFailures = new Set<string>()
  private candidateQueryFailed = false
  private generation = 0

  constructor(private readonly deps: Deps) {}

  get size(): number {
    return this.cuts.size + this.failures.size
  }

  has(id: string): boolean {
    return this.cuts.has(id)
  }

  /** The cut as the journal stands now, with a switch standing in for an unknown reset. */
  async read(id: string, cold = false): Promise<HostUsageLimitCut | null> {
    const cut = await this.readJournal(id, cold)
    return cut && this.deps.switchReset(id, cut)
  }

  /** The sweep reads the journal's own cut: it attributes the chat before a switch can stand in. */
  private async readJournal(id: string, cold = false): Promise<HostUsageLimitCut | null> {
    if (this.deps.sessions.has(id)) {
      this.cuts.delete(id)
      return this.deps.readLoadedCut(id)
    }
    if (!this.cuts.has(id) && cold) {
      const gen = this.generation
      const cut = await this.deps.readSavedCut(id)
      if (gen === this.generation && !this.deps.sessions.has(id)) {
        this.cuts.set(id, cut)
      }
      return cut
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

  /** Filters unread chats via one indexed query, then budgets candidate history reads to three per pass. */
  async readUnread(visible: readonly string[]): Promise<void> {
    const unread = visible.filter(
      (id) => !this.deps.sessions.has(id) && !this.cuts.has(id) && !this.failures.has(id)
    )
    if (unread.length === 0) {
      return
    }
    const gen = this.generation
    let candidates: readonly string[] = unread
    if (this.deps.readUsageLimitCandidates) {
      try {
        const matched = new Set(await this.deps.readUsageLimitCandidates(unread))
        if (gen !== this.generation) {
          return
        }
        this.candidateQueryFailed = false
        const next: string[] = []
        for (const id of unread) {
          if (this.deps.sessions.has(id) || this.cuts.has(id) || this.failures.has(id)) {
            continue
          }
          if (matched.has(id)) {
            next.push(id)
          } else {
            this.cuts.set(id, null)
          }
        }
        candidates = next
      } catch (error) {
        if (gen !== this.generation) {
          return
        }
        if (!this.candidateQueryFailed) {
          this.candidateQueryFailed = true
          this.deps.logger.warn('usage-limit continue could not filter unread chats', {
            scope: 'usage-limit-continue',
            error
          })
        }
      }
    }
    for (const id of candidates.slice(0, 3)) {
      if (gen !== this.generation) {
        return
      }
      if (this.deps.sessions.has(id) || this.cuts.has(id) || this.failures.has(id)) {
        continue
      }
      try {
        await this.readJournal(id, true)
        this.failures.delete(id)
      } catch (error) {
        if (gen !== this.generation) {
          return
        }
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
  }

  retain(shown: ReadonlySet<string>): void {
    for (const cache of [this.cuts, this.failures]) {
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
    this.generation += 1
    this.cuts.delete(id)
    this.failures.delete(id)
    this.sweepFailures.delete(id)
  }

  clear(): void {
    this.generation += 1
    this.candidateQueryFailed = false
    this.cuts.clear()
    this.failures.clear()
    this.sweepFailures.clear()
  }
}
