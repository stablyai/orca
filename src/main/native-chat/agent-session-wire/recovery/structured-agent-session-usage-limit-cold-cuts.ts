import type { HostUsageLimitCut } from './structured-agent-session-usage-limit-chain'
import type { JournalSqlSavedCut } from '../../agent-session-journal/journal-sql-saved-cut'
import type { StructuredAgentSessionHostDeps as HostDeps } from '../host/structured-agent-session-host-types'

export type UsageLimitCutReads = {
  sessions: ReadonlyMap<string, unknown>
  readSavedCut: (id: string) => Promise<JournalSqlSavedCut>
  readLoadedCut: (id: string) => Promise<HostUsageLimitCut | null>
}

type CutRead = HostUsageLimitCut | null | 'unavailable'
type Discovery = { member: number; cut?: HostUsageLimitCut | null; read?: Promise<CutRead> }

/** New or invalidated members precede retries. Only outstanding work is visited each pass. */
export class UsageLimitColdCuts {
  private readonly members = new Map<string, Discovery>()
  private readonly fresh = new Set<string>()
  private readonly retries = new Set<string>()
  private readonly reported = new Set<string>()
  readonly cuts = new Map<string, HostUsageLimitCut>()

  constructor(private readonly deps: UsageLimitCutReads & { logger: HostDeps['logger'] }) {}

  get owing(): boolean {
    return this.fresh.size > 0 || this.retries.size > 0 || this.cuts.size > 0
  }

  change(id: string, member: number | null): void {
    this.cuts.delete(id)
    this.fresh.delete(id)
    this.retries.delete(id)
    this.reported.delete(id)
    if (member === null) {
      this.members.delete(id)
    } else {
      this.members.set(id, { member })
      this.fresh.add(id)
    }
  }

  invalidate = (id: string): void => {
    const current = this.members.get(id)
    if (current) {
      this.change(id, current.member)
    }
  }

  member(id: string): number | undefined {
    return this.members.get(id)?.member
  }

  async read(id: string): Promise<HostUsageLimitCut | null> {
    const entry = this.members.get(id)
    const answer = entry ? await this.discover(id, entry) : await this.readCut(id)
    return answer === 'unavailable' || this.members.get(id) !== entry ? null : answer
  }

  async readUnread(): Promise<void> {
    const selected: string[] = []
    for (const queue of [this.fresh, this.retries]) {
      for (const id of queue) {
        selected.push(id)
        if (selected.length === 3) {
          break
        }
      }
      if (selected.length === 3) {
        break
      }
    }
    for (const id of selected) {
      const entry = this.members.get(id)
      if (entry) {
        await this.discover(id, entry)
      }
    }
  }

  clear(): void {
    this.members.clear()
    this.cuts.clear()
    this.fresh.clear()
    this.retries.clear()
    this.reported.clear()
  }

  private discover(id: string, entry: Discovery): Promise<CutRead> {
    if (entry.cut !== undefined) {
      return Promise.resolve(entry.cut)
    }
    entry.read ??= this.readCut(id)
      .catch((error: unknown): CutRead => {
        if (this.members.get(id) === entry && !this.reported.has(id)) {
          this.reported.add(id)
          this.deps.logger.warn('usage-limit continue could not read a chat', {
            scope: 'usage-limit-continue', sessionId: id, error
          })
        }
        return 'unavailable'
      })
      .then((cut) => {
        if (this.members.get(id) !== entry) {
          return 'unavailable'
        }
        entry.read = undefined
        this.fresh.delete(id)
        this.retries.delete(id)
        if (cut === 'unavailable') {
          this.retries.add(id)
        } else {
          this.reported.delete(id)
          entry.cut = cut
          if (cut) {
            this.cuts.set(id, cut)
          }
        }
        return cut
      })
    return entry.read
  }

  private async readCut(id: string): Promise<CutRead> {
    const handle = this.deps.sessions.get(id)
    const answer = handle ? await this.deps.readLoadedCut(id) : await this.readSavedCut(id)
    if (this.deps.sessions.get(id) !== handle) {
      return 'unavailable'
    }
    return answer
  }

  private async readSavedCut(id: string): Promise<CutRead> {
    const saved = await this.deps.readSavedCut(id)
    return saved.kind === 'cut' ? saved.cut : saved.kind === 'empty' ? null : 'unavailable'
  }
}
