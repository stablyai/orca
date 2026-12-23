import { agentSessionLeaseMayBeHeld } from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionStoreState } from './agent-session-store-state'

/** Chats whose lease may be held, kept by committed record writes so lease renewal and restart
 *  reconciliation never walk the history. Derived only; nothing is saved. */
export class AgentSessionLeaseHolderIndex {
  private readonly sessionIds = new Set<string>()
  private readonly unreconciled = new Set<string>()

  hasUnreconciled = (): boolean => this.unreconciled.size > 0

  constructor(state: AgentSessionStoreState) {
    for (const [sessionId, record] of state.records) {
      if (agentSessionLeaseMayBeHeld(record.lease)) {
        this.sessionIds.add(sessionId)
        this.trackUnreconciled(sessionId, record.lease.unreconciled)
      }
    }
  }

  applyCommitted(
    state: AgentSessionStoreState,
    records: { upsert: readonly (readonly [string, string])[]; remove: readonly string[] }
  ): void {
    for (const [sessionId] of records.upsert) {
      const record = state.records.get(sessionId)
      if (record && agentSessionLeaseMayBeHeld(record.lease)) {
        this.sessionIds.add(sessionId)
        this.trackUnreconciled(sessionId, record.lease.unreconciled)
      } else {
        this.sessionIds.delete(sessionId)
        this.unreconciled.delete(sessionId)
      }
    }
    for (const sessionId of records.remove) {
      this.sessionIds.delete(sessionId)
      this.unreconciled.delete(sessionId)
    }
  }

  private trackUnreconciled(id: string, unreconciled: boolean | undefined): void {
    if (unreconciled) {
      this.unreconciled.add(id)
    } else {
      this.unreconciled.delete(id)
    }
  }

  list(state: AgentSessionStoreState): AgentSessionRecord[] {
    return [...this.sessionIds].flatMap((sessionId) => state.records.get(sessionId) ?? [])
  }
}
