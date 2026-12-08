import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { isUsageLimitChatOpen } from './structured-agent-session-usage-limit-disposition'

type TrackerStore = Parameters<typeof isUsageLimitChatOpen>[0] & {
  hostId: string
  getRecord(id: string):
    | (Pick<AgentSessionRecord, 'provider'> & {
        location: Pick<AgentSessionRecord['location'], 'executionHostId' | 'wslDistro'>
      })
    | null
}

/** Tracks which providers currently have an open, actively blocked host usage-limited chat so
 *  host login watchers only run while needed. */
export class UsageLimitProviderTracker {
  private readonly bySession = new Map<string, AgentSessionRecord['provider']>()

  constructor(
    private readonly onChange:
      | ((providers: ReadonlySet<AgentSessionRecord['provider']>) => void)
      | undefined
  ) {}

  noteCut(id: string, blocked: boolean, store: TrackerStore): void {
    const record = blocked && isUsageLimitChatOpen(store, id) ? store.getRecord(id) : null
    const provider =
      record &&
      record.location.executionHostId === store.hostId &&
      record.location.wslDistro === null
        ? record.provider
        : undefined
    const prev = this.bySession.get(id)
    if (provider === prev) {
      return
    }
    if (provider === undefined) {
      this.bySession.delete(id)
    } else {
      this.bySession.set(id, provider)
    }
    this.notify()
  }

  retain(shown: ReadonlySet<string>): void {
    let changed = false
    for (const id of this.bySession.keys()) {
      if (!shown.has(id)) {
        this.bySession.delete(id)
        changed = true
      }
    }
    if (changed) {
      this.notify()
    }
  }

  providers(): ReadonlySet<AgentSessionRecord['provider']> {
    return new Set(this.bySession.values())
  }

  clear(): void {
    if (this.bySession.size === 0) {
      return
    }
    this.bySession.clear()
    this.notify()
  }

  private notify(): void {
    this.onChange?.(new Set(this.bySession.values()))
  }
}
