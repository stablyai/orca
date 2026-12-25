import type { AgentSessionUsageLimitSwitchReason } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-usage-limit-switch-reason'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { HostUsageLimitCut } from './structured-agent-session-usage-limit-chain'

export type AccountSwitchVerdict = 'moved' | 'stays'
export type AccountSwitchHold = boolean | 'pending' | 'quiet' | 'moved'

export type AccountSwitchRuntimeHooks = {
  running: () => boolean
  cancelling: (id: string, cut: HostUsageLimitCut) => boolean
  readCut: (id: string) => Promise<HostUsageLimitCut | null>
  onHold: (sessionId: string) => void
}

export type SwitchVerdictEntry = {
  reason?: AgentSessionUsageLimitSwitchReason
  sessionId: string
  turnItemId: string
  /** Set once the account switch commits; verdict stays pending until continuation is accepted or abandoned. */
  switched?: boolean
  /** Set when a committed switch was released without continuation so it is not re-switched in a loop. */
  switchedAbandoned?: boolean
  verdict?: AccountSwitchVerdict
  waiters: Set<(verdict: AccountSwitchVerdict) => void>
}

export const switchVerdictTurnKey = (sessionId: string, turnItemId: string) =>
  `${sessionId}\0${turnItemId}`

export function resolveSwitchVerdictWaiters(
  entry: SwitchVerdictEntry,
  verdict: AccountSwitchVerdict
): void {
  entry.waiters.forEach((resolve) => resolve(verdict))
  entry.waiters.clear()
}

export function createSwitchVerdictIndex(onRemove: (key: string) => void) {
  const entries = new Map<string, SwitchVerdictEntry>()
  const bySession = new Map<string, Set<string>>()
  const settledBySession = new Map<string, string>()
  const byTurn = new Map<string, string>()
  const pending = new Set<string>()
  const insert = (key: string, entry: SwitchVerdictEntry) => {
    entries.set(key, entry)
    const keys = bySession.get(entry.sessionId) ?? new Set<string>()
    bySession.set(entry.sessionId, keys.add(key))
    byTurn.set(switchVerdictTurnKey(entry.sessionId, entry.turnItemId), key)
    if (entry.verdict === undefined) {
      pending.add(key)
    } else {
      settledBySession.set(entry.sessionId, key)
    }
  }
  const remove = (key: string) => {
    const entry = entries.get(key)
    if (!entry) {
      return
    }
    entries.delete(key)
    pending.delete(key)
    onRemove(key)
    if (settledBySession.get(entry.sessionId) === key) {
      settledBySession.delete(entry.sessionId)
    }
    const keys = bySession.get(entry.sessionId)
    keys?.delete(key)
    if (keys?.size === 0) {
      bySession.delete(entry.sessionId)
    }
    const tk = switchVerdictTurnKey(entry.sessionId, entry.turnItemId)
    if (byTurn.get(tk) === key) {
      byTurn.delete(tk)
    }
  }
  const dropSettledForSession = (sessionId: string, keepKey?: string) => {
    const prev = settledBySession.get(sessionId)
    if (prev !== undefined && prev !== keepKey) {
      remove(prev)
    }
  }
  const record = (
    key: string,
    sessionId: string,
    turnItemId: string,
    verdict: AccountSwitchVerdict,
    released?: Set<string>,
    reason?: SwitchVerdictEntry['reason']
  ) => {
    const existing = entries.get(key)
    if (existing?.verdict === 'moved') {
      return
    }
    if (!existing) {
      dropSettledForSession(sessionId, key)
      insert(key, { sessionId, turnItemId, verdict, reason, waiters: new Set() })
      return
    }
    existing.reason = reason
    if (existing.verdict === verdict) {
      return
    }
    const wasPending = existing.verdict === undefined
    existing.switched = false
    existing.verdict = verdict
    pending.delete(key)
    dropSettledForSession(existing.sessionId, key)
    settledBySession.set(existing.sessionId, key)
    resolveSwitchVerdictWaiters(existing, verdict)
    if (wasPending && verdict === 'stays' && released) {
      released.add(existing.sessionId)
    }
  }

  return {
    record,
    entries,
    bySession,
    settledBySession,
    byTurn,
    pending,
    insert,
    remove,
    dropSettledForSession
  }
}

/** An undecided hold is `quiet` once its switch committed, or unless the provider knows another
 *  saved account could take the chat over; either way there is no switch to announce. */
export function undecidedSwitchHold(
  deps: StructuredAgentSessionMutationContext['deps'],
  id: string,
  entry?: { switched?: boolean }
): 'pending' | 'quiet' {
  const provider = deps.store.getRecord(id)?.provider
  const adapter = provider
    ? deps.usageLimitAutoContinue?.automaticSwitchAdapters?.get(provider)
    : undefined
  return entry?.switched || adapter?.hasOtherAccount?.() !== true ? 'quiet' : 'pending'
}
