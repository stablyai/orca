import { agentSessionLeaseMayBeHeld } from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionStoreState } from './agent-session-store-state'

type Holder = { id: string; renewable?: { previous: Holder | null; next: Holder | null } }

/** Chats whose lease may be held, kept by committed record writes so lease renewal and restart
 *  reconciliation never walk the history. Derived only; nothing is saved. */
export class AgentSessionLeaseHolderIndex {
  private readonly holders = new Map<string, Holder>()
  private firstRenewable: Holder | null = null
  private lastRenewable: Holder | null = null
  private readonly renewalListeners = new Set<() => void>()

  constructor(state: AgentSessionStoreState) {
    for (const [sessionId, record] of state.records) {
      this.update(sessionId, record)
    }
  }

  applyCommitted(
    state: AgentSessionStoreState,
    records: { upsert: readonly (readonly [string, string])[]; remove: readonly string[] }
  ): boolean {
    const renewableBefore = this.hasRenewable()
    for (const [sessionId] of records.upsert) {
      this.update(sessionId, state.records.get(sessionId))
    }
    for (const sessionId of records.remove) {
      this.update(sessionId, undefined)
    }
    return renewableBefore !== this.hasRenewable()
  }

  list(state: AgentSessionStoreState): AgentSessionRecord[] {
    return [...this.holders.keys()].flatMap((sessionId) => state.records.get(sessionId) ?? [])
  }

  listRenewable(state: AgentSessionStoreState): AgentSessionRecord[] {
    const records: AgentSessionRecord[] = []
    for (let entry = this.firstRenewable; entry; entry = entry.renewable!.next) {
      records.push(state.records.get(entry.id)!)
    }
    return records
  }

  hasRenewable = (): boolean => this.firstRenewable !== null

  onRenewableChange = (listener: () => void): (() => void) => {
    this.renewalListeners.add(listener)
    return () => this.renewalListeners.delete(listener)
  }

  notifyRenewableChange(): void {
    for (const listener of this.renewalListeners) {
      try {
        listener()
      } catch (error) {
        console.warn('[agent-session] renewable lease listener failed', error)
      }
    }
  }

  private update(id: string, record: AgentSessionRecord | undefined): void {
    let entry = this.holders.get(id)
    const lease = record?.lease
    if (!lease || !agentSessionLeaseMayBeHeld(lease)) {
      if (entry) {
        this.unlink(entry)
        this.holders.delete(id)
      }
      return
    }
    if (!entry) {
      entry = { id }
      this.holders.set(id, entry)
    }
    if (
      lease.unreconciled ||
      lease.claimStatus !== 'live' ||
      lease.ownerProcess === null ||
      lease.handoffStage === 'recovering'
    ) {
      this.unlink(entry)
    } else if (!entry.renewable) {
      const previous = this.lastRenewable
      entry.renewable = { previous, next: null }
      if (previous) {
        previous.renewable!.next = entry
      } else {
        this.firstRenewable = entry
      }
      this.lastRenewable = entry
    }
  }

  private unlink(entry: Holder): void {
    if (!entry.renewable) {
      return
    }
    const { previous, next } = entry.renewable
    if (previous) {
      previous.renewable!.next = next
    } else {
      this.firstRenewable = next
    }
    if (next) {
      next.renewable!.previous = previous
    } else {
      this.lastRenewable = previous
    }
    delete entry.renewable
  }
}
