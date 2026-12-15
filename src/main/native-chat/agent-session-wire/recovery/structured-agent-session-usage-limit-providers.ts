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
  private readonly heldBySession = new Map<string, AgentSessionRecord['provider']>()

  constructor(
    private readonly onChange:
      | ((providers: ReadonlySet<AgentSessionRecord['provider']>) => void)
      | undefined
  ) {}

  noteCut(id: string, blocked: boolean, store: TrackerStore, held = blocked): void {
    const open = isUsageLimitChatOpen(store, id)
    const openRecord = (blocked || held) && open ? store.getRecord(id) : null
    if (held && openRecord) {
      this.heldBySession.set(id, openRecord.provider)
    } else {
      this.heldBySession.delete(id)
    }
    const provider =
      blocked &&
      openRecord &&
      openRecord.location.executionHostId === store.hostId &&
      openRecord.location.wslDistro === null
        ? openRecord.provider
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

  /** Open sessions currently holding an active usage-limit cut (optionally filtered by provider). */
  heldSessionIds = (provider?: AgentSessionRecord['provider']): Set<string> =>
    new Set(
      [...this.heldBySession].flatMap(([id, p]) =>
        provider === undefined || p === provider ? [id] : []
      )
    )

  /** Providers that currently have at least one open held usage-limited chat. */
  heldProviders = (): Set<AgentSessionRecord['provider']> => new Set(this.heldBySession.values())

  retain(shown: ReadonlySet<string>): void {
    this.heldBySession.forEach((_, id) => !shown.has(id) && this.heldBySession.delete(id))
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

  clear(): void {
    this.heldBySession.clear()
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
