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
  private readonly resetBySession = new Map<string, number>()

  constructor(
    private readonly onChange:
      | ((providers: ReadonlySet<AgentSessionRecord['provider']>) => void)
      | undefined
  ) {}

  noteCut(id: string, blocked: boolean, store: TrackerStore, resetsAt?: number): void {
    const record = blocked && isUsageLimitChatOpen(store, id) ? store.getRecord(id) : null
    const provider =
      record &&
      record.location.executionHostId === store.hostId &&
      record.location.wslDistro === null
        ? record.provider
        : undefined
    if (provider !== undefined && resetsAt !== undefined && Number.isFinite(resetsAt)) {
      this.resetBySession.set(id, resetsAt)
    } else {
      this.resetBySession.delete(id)
    }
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
        this.resetBySession.delete(id)
        changed = true
      }
    }
    if (changed) {
      this.notify()
    }
  }

  /** Open local chats blocked at their last sweep read. */
  sessionIds(): string[] {
    return [...this.bySession.keys()]
  }

  providers(): ReadonlySet<AgentSessionRecord['provider']> {
    return new Set(this.bySession.values())
  }

  /** The earliest known reset of each provider with a blocked chat; providers with none are absent. */
  resets(): ReadonlyMap<AgentSessionRecord['provider'], number> {
    const byProvider = new Map<AgentSessionRecord['provider'], number>()
    for (const [id, provider] of this.bySession) {
      const resetsAt = this.resetBySession.get(id)
      if (resetsAt !== undefined) {
        byProvider.set(provider, Math.min(byProvider.get(provider) ?? resetsAt, resetsAt))
      }
    }
    return byProvider
  }

  clear(): void {
    this.resetBySession.clear()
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
