import type { HostUsageLimitCut } from './structured-agent-session-usage-limit-chain'
import type { StructuredAgentSessionHostDeps as HostDeps } from '../host/structured-agent-session-host-types'
import {
  deferRecovery,
  isPermanentJournalFailure,
  type RecoveryRetry
} from './structured-agent-session-recovery-retry'

const READS_PER_PASS = 3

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
  isOpen?: (id: string) => boolean
  /** The cut with a switch standing in for its unknown reset (UsageLimitAccountHolds). */
  switchReset: (id: string, cut: HostUsageLimitCut) => HostUsageLimitCut
}

/** After a read succeeds, each waiting retry is brought forward to now, once. */
type JournalReadRetry = RecoveryRetry & { broughtForward: boolean }

/** The cuts of chats that aren't loaded, read from history a few per pass. */
export class UsageLimitColdCuts {
  /** Null for a chat without a usage-limit cut, 'damage' for one whose journal can't be read at all. */
  private readonly cuts = new Map<string, HostUsageLimitCut | null | 'damage'>()
  /** Unopened chats already classified as candidates, read a few per pass without re-querying. */
  private readonly candidates = new Set<string>()
  private readonly notYetBroughtForward = new Set<string>()
  private readonly retries = new Map<string, JournalReadRetry>()
  /** Chats whose sweep read threw, so each failure is logged once rather than every pass. */
  private readonly sweepFailures = new Set<string>()
  private candidateQueryRetry?: RecoveryRetry
  /** Running `readUnread` passes: the chats forgotten since each began, and the chats it was given. */
  private readonly activePasses = new Map<Set<string>, readonly string[]>()
  /** Journal reads on their way, one per chat. */
  private readonly journalReads = new Map<string, Promise<HostUsageLimitCut | null>>()

  constructor(private readonly deps: Deps) {}

  private now = () => (this.deps.now ?? Date.now)()

  private bringRetriesForward(): void {
    for (const id of this.notYetBroughtForward) {
      const retry = this.retries.get(id)
      if (retry && !this.candidates.has(id) && !this.journalReads.has(id)) {
        retry.broughtForward = true
        retry.due = Math.min(retry.due, this.now())
      }
    }
    this.notYetBroughtForward.clear()
    this.deps.onReadSuccess?.()
  }

  has(id: string): boolean {
    return this.cuts.has(id) && this.cuts.get(id) !== 'damage'
  }

  /** The cut as the journal stands now, with a switch standing in for an unknown reset. */
  async read(
    id: string,
    cold = false,
    loaded: 'shared' | 'fresh' = 'shared'
  ): Promise<HostUsageLimitCut | null> {
    const cut = await (loaded === 'fresh' && this.deps.sessions.has(id)
      ? this.deps.readLoadedCut(id)
      : this.readJournal(id, cold))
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
    const retry = loaded ? undefined : this.retries.get(id)
    const existing = this.journalReads.get(id)
    if (existing) {
      return existing
    }
    if (sweep && retry && retry.due > this.now()) {
      return Promise.resolve(null)
    }
    const session = this.deps.sessions.get(id)
    const wasOpen = this.isOpen(id)
    const isCurrent = () =>
      this.journalReads.get(id) === read &&
      this.deps.sessions.has(id) === loaded &&
      this.deps.sessions.get(id) === session &&
      (loaded || !wasOpen || this.isOpen(id))
    this.candidates.delete(id)
    this.retries.delete(id)
    this.notYetBroughtForward.delete(id)
    const read = Promise.resolve().then(async () => {
      try {
        if (!isCurrent()) {
          return null
        }
        const cut = await (loaded ? this.deps.readLoadedCut(id) : this.deps.readSavedCut(id))
        if (!isCurrent()) {
          return null
        }
        if (!loaded && wasOpen) {
          this.cuts.set(id, cut)
        }
        this.sweepFailures.delete(id)
        this.bringRetriesForward()
        return cut
      } catch (error) {
        if (!isCurrent()) {
          return null
        }
        if (loaded) {
          throw error
        }
        if (isPermanentJournalFailure(error)) {
          this.cuts.set(id, 'damage')
        } else {
          const broughtForward = retry?.broughtForward ?? false
          this.retries.set(id, { ...deferRecovery(this.now(), retry), broughtForward })
          if (!broughtForward) {
            this.notYetBroughtForward.add(id)
          }
        }
        throw error
      } finally {
        if (this.journalReads.get(id) === read) {
          this.journalReads.delete(id)
        }
      }
    })
    this.journalReads.set(id, read)
    return read
  }

  /** One chat that can't be read (a corrupt journal) is skipped this pass instead of failing it. */
  async readForSweep(id: string, cold = false): Promise<HostUsageLimitCut | null | 'unreadable'> {
    try {
      return await this.readJournal(id, cold, true)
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

  /** Classifies newly unread chats once via an indexed query, then reads a few candidates per pass. */
  async readUnread(visible: readonly string[], recovered?: ReadonlySet<string>): Promise<void> {
    const forgotten = new Set<string>()
    this.activePasses.set(forgotten, visible)
    const isUnread = (id: string) =>
      this.activePasses.has(forgotten) &&
      !forgotten.has(id) &&
      this.isOpen(id) &&
      !this.deps.sessions.has(id) &&
      !this.cuts.has(id) &&
      !this.journalReads.has(id)
    const now = this.now()
    try {
      this.retries.forEach((retry, id) => {
        if (retry.due <= now && isUnread(id)) {
          this.candidates.add(id)
        }
      })
      recovered?.forEach((id) => {
        if (isUnread(id) && !this.retries.has(id)) {
          this.candidates.add(id)
        }
      })
      const unclassified = visible.filter(
        (id) => isUnread(id) && !this.candidates.has(id) && !this.retries.has(id)
      )
      const readCandidates = this.deps.readUsageLimitCandidates
      if (
        readCandidates &&
        unclassified.length &&
        (!this.candidateQueryRetry || this.candidateQueryRetry.due <= now)
      ) {
        try {
          const candidateIds = await readCandidates(unclassified)
          if (unclassified.some(isUnread)) {
            this.candidateQueryRetry = undefined
            this.bringRetriesForward()
            const matched = candidateIds && new Set(candidateIds)
            for (const id of unclassified) {
              if (!isUnread(id) || this.retries.has(id)) {
                continue
              }
              // Without an index any chat may have a cut.
              if (!matched || matched.has(id)) {
                this.candidates.add(id)
              } else {
                this.cuts.set(id, null)
              }
            }
          }
        } catch (error) {
          if (unclassified.some(isUnread)) {
            if (!this.candidateQueryRetry) {
              this.deps.logger.warn('usage-limit continue could not filter unread chats', {
                scope: 'usage-limit-continue',
                error
              })
            }
            this.candidateQueryRetry = deferRecovery(this.now(), this.candidateQueryRetry)
          }
        }
      }
      let remaining = READS_PER_PASS
      const readAnyway = !readCandidates || this.candidateQueryRetry ? unclassified : []
      for (const id of [...this.candidates, ...readAnyway]) {
        if (isUnread(id)) {
          await this.readForSweep(id, true)
          if (--remaining === 0) {
            break
          }
        }
      }
    } finally {
      this.activePasses.delete(forgotten)
    }
  }

  retain(shown: ReadonlySet<string>): void {
    for (const [forgotten, ids] of this.activePasses) {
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
    this.activePasses.forEach((_ids, forgotten) => forgotten.add(id))
    this.caches.forEach((cache) => cache.delete(id))
  }

  private readonly caches = [
    this.cuts,
    this.candidates,
    this.retries,
    this.notYetBroughtForward,
    this.sweepFailures,
    this.journalReads
  ]

  clear(): void {
    this.activePasses.clear()
    this.candidateQueryRetry = undefined
    this.caches.forEach((cache) => cache.clear())
  }
}
