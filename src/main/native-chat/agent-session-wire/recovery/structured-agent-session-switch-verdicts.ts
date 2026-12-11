import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { HostUsageLimitCut } from './structured-agent-session-usage-limit-chain'
import { usageLimitCutContinuable } from './structured-agent-session-usage-limit-disposition'
import { eligibleAccountSwitchCut } from './structured-agent-session-switch-eligibility'
import { undecidedSwitchHold } from './structured-agent-session-switch-hold'
import { automaticSwitchCutIdentity } from '../../../providers/accounts/automatic-account-switch'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult
} from '../../../providers/accounts/automatic-switch-adapter'

export { eligibleAccountSwitchCut }

export type AccountSwitchVerdict = 'moved' | 'stays'
export type AccountSwitchHold = boolean | 'pending' | 'quiet' | 'moved'

export type AccountSwitchRuntimeHooks = {
  running: () => boolean
  cancelling: (id: string, cut: HostUsageLimitCut) => boolean
  readCut: (id: string) => Promise<HostUsageLimitCut | null>
  onHold: (sessionId: string) => void
}

type SwitchVerdictEntry = {
  sessionId: string
  turnItemId: string
  /** Set once the account switch commits; verdict stays pending until continuation is accepted or abandoned. */
  switched?: boolean
  /** Set when a committed switch was released without continuation so it is not re-switched in a loop. */
  switchedAbandoned?: boolean
  verdict?: AccountSwitchVerdict
  waiters: Set<(verdict: AccountSwitchVerdict) => void>
}

type CutRef = { turnItemId: string; resetsAt?: number } | null | undefined

const turnKey = (sessionId: string, turnItemId: string) => `${sessionId}\0${turnItemId}`

/** Owns in-memory per-cut switch verdicts, hold predicates, waiters, and release reconciliation. */
export function createAccountSwitchVerdicts(
  deps: StructuredAgentSessionMutationContext['deps'],
  reobserveTurnEnd: (id: string) => void | Promise<void>,
  warn: (error: unknown) => void,
  defaultReadCut: (id: string) => Promise<HostUsageLimitCut | null>
) {
  const entries = new Map<string, SwitchVerdictEntry>()
  const bySession = new Map<string, Set<string>>()
  const settledBySession = new Map<string, string>()
  const byTurn = new Map<string, string>()
  const pending = new Set<string>()
  let hooks: AccountSwitchRuntimeHooks = {
    running: () => true,
    cancelling: () => false,
    readCut: defaultReadCut,
    onHold: () => {}
  }

  const active = () =>
    hooks.running() && deps.usageLimitAutoContinue?.isAccountSwitchingEnabled?.() === true

  const resolveWaiters = (entry: SwitchVerdictEntry, verdict: AccountSwitchVerdict) => {
    entry.waiters.forEach((resolve) => resolve(verdict))
    entry.waiters.clear()
  }

  const insert = (key: string, entry: SwitchVerdictEntry) => {
    entries.set(key, entry)
    const keys = bySession.get(entry.sessionId) ?? new Set<string>()
    bySession.set(entry.sessionId, keys.add(key))
    byTurn.set(turnKey(entry.sessionId, entry.turnItemId), key)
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
    if (settledBySession.get(entry.sessionId) === key) {
      settledBySession.delete(entry.sessionId)
    }
    const keys = bySession.get(entry.sessionId)
    keys?.delete(key)
    if (keys?.size === 0) {
      bySession.delete(entry.sessionId)
    }
    const tk = turnKey(entry.sessionId, entry.turnItemId)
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
    released?: Set<string>
  ) => {
    const existing = entries.get(key)
    if (existing?.verdict === 'moved' || existing?.verdict === verdict) {
      return
    }
    if (!existing) {
      dropSettledForSession(sessionId, key)
      insert(key, { sessionId, turnItemId, verdict, waiters: new Set() })
      return
    }
    const wasPending = existing.verdict === undefined
    existing.switched = false
    existing.verdict = verdict
    pending.delete(key)
    dropSettledForSession(existing.sessionId, key)
    settledBySession.set(existing.sessionId, key)
    resolveWaiters(existing, verdict)
    if (wasPending && verdict === 'stays' && released) {
      released.add(existing.sessionId)
    }
  }

  const markSwitched = (key: string, sessionId: string, turnItemId: string) => {
    const existing = entries.get(key)
    if (existing?.verdict === 'moved' || existing?.switchedAbandoned) {
      return
    }
    if (!existing) {
      dropSettledForSession(sessionId, key)
      insert(key, { sessionId, turnItemId, switched: true, waiters: new Set() })
      return
    }
    existing.switched = true
    if (existing.verdict !== undefined) {
      existing.verdict = undefined
      if (settledBySession.get(existing.sessionId) === key) {
        settledBySession.delete(existing.sessionId)
      }
      pending.add(key)
    }
  }

  const confirmContinued = (id: string, cut: NonNullable<CutRef>) => {
    const key = automaticSwitchCutIdentity(id, cut)
    const existing = entries.get(key)
    if (existing && existing.verdict !== 'moved') {
      record(key, existing.sessionId, existing.turnItemId, 'moved')
    }
  }

  const abandonSwitched = async (keys: Iterable<string>, keepKey?: string) => {
    const released = new Set<string>()
    for (const key of keys) {
      const entry = key === keepKey ? undefined : entries.get(key)
      if (entry && entry.verdict === undefined && entry.switched) {
        entry.switchedAbandoned = true
        record(key, entry.sessionId, entry.turnItemId, 'stays', released)
      }
    }
    if (released.size > 0) {
      await notifyReleased(released)
    }
  }

  const notifyReleased = async (released: ReadonlySet<string>) => {
    await Promise.all([...released].map((id) => Promise.resolve(reobserveTurnEnd(id)).catch(warn)))
  }

  const wait = (entry: SwitchVerdictEntry): Promise<AccountSwitchVerdict> =>
    entry.verdict !== undefined
      ? Promise.resolve(entry.verdict)
      : new Promise((resolve) => entry.waiters.add(resolve))

  const undecided = (id: string, entry?: SwitchVerdictEntry) => undecidedSwitchHold(deps, id, entry)
  const holdsEnd = (id: string, cut: HostUsageLimitCut | null | undefined): AccountSwitchHold => {
    if (!cut) {
      return false
    }
    const key = automaticSwitchCutIdentity(id, cut)
    const existing = entries.get(key)
    if (existing) {
      return existing.verdict === 'stays' ? false : (existing.verdict ?? undecided(id, existing))
    }
    // Once a continuation is accepted, the journal no longer reports a usage-limit cut, so match by turn id.
    const byTurnKey = byTurn.get(turnKey(id, cut.turnItemId))
    if (byTurnKey !== undefined && entries.get(byTurnKey)?.verdict === 'moved') {
      return 'moved'
    }
    if (
      !eligibleAccountSwitchCut(deps, id, cut, active(), hooks.cancelling) ||
      !usageLimitCutContinuable(deps, id, cut)
    ) {
      return false
    }
    dropSettledForSession(id, key)
    insert(key, { sessionId: id, turnItemId: cut.turnItemId, waiters: new Set() })
    hooks.onHold(id)
    return undecided(id)
  }

  const awaitSwitch = async (
    id: string,
    turnItemId: string
  ): Promise<AccountSwitchVerdict | null> => {
    const existingKey = byTurn.get(turnKey(id, turnItemId))
    const existing = existingKey !== undefined ? entries.get(existingKey) : undefined
    if (existing) {
      return wait(existing)
    }
    const cut = await hooks.readCut(id).catch(() => null)
    if (!cut || cut.turnItemId !== turnItemId || !holdsEnd(id, cut)) {
      return null
    }
    const entry = entries.get(automaticSwitchCutIdentity(id, cut))
    return entry ? wait(entry) : null
  }

  const recordCandidates = (
    candidates: readonly AutomaticAccountSwitchCut[],
    moved: Extract<AutomaticAccountSwitchResult, AutomaticAccountSwitchCut> | undefined,
    isMovedBySwitch: (id: string, cut: HostUsageLimitCut) => boolean,
    processedKeys: Set<string>,
    released: Set<string>
  ) => {
    const movedList = moved ? (moved.handled?.length ? moved.handled : [moved]) : []
    const movedKeys = new Set(movedList.map((c) => automaticSwitchCutIdentity(c.id, c.cut)))
    for (const c of candidates) {
      const key = automaticSwitchCutIdentity(c.id, c.cut)
      processedKeys.add(key)
      if (movedKeys.has(key) || isMovedBySwitch(c.id, c.cut)) {
        markSwitched(key, c.id, c.cut.turnItemId)
      } else {
        record(key, c.id, c.cut.turnItemId, 'stays', released)
      }
    }
  }

  const reconcilePass = async (
    pendingAtStart: ReadonlySet<string>,
    processedKeys: ReadonlySet<string>,
    deferredKeys: ReadonlySet<string>,
    released: Set<string>,
    options: { scopedSessionIds?: ReadonlySet<string> } = {}
  ) => {
    for (const key of pendingAtStart) {
      const entry = entries.get(key)
      if (
        entry &&
        entry.verdict === undefined &&
        !entry.switched &&
        (!options.scopedSessionIds || options.scopedSessionIds.has(entry.sessionId)) &&
        !processedKeys.has(key) &&
        !deferredKeys.has(key)
      ) {
        record(key, entry.sessionId, entry.turnItemId, 'stays', released)
      }
    }
    await notifyReleased(released)
  }

  const releasePending = (scopedSessionIds?: ReadonlySet<string>) =>
    reconcilePass(new Set(pending), new Set(), new Set(), new Set(), { scopedSessionIds })

  const retain = (shown: ReadonlySet<string>) => {
    for (const [sessionId, keys] of bySession) {
      if (!shown.has(sessionId)) {
        for (const key of keys) {
          const entry = entries.get(key)
          if (entry && entry.verdict === undefined) {
            resolveWaiters(entry, 'stays')
          }
          remove(key)
        }
      }
    }
  }

  const clear = () => {
    pending.forEach((key) => entries.get(key)?.waiters.forEach((resolve) => resolve('stays')))
    ;[entries, bySession, settledBySession, byTurn, pending].forEach((c) => c.clear())
  }

  const entryFor = (id: string, cut: CutRef) =>
    cut == null ? undefined : entries.get(automaticSwitchCutIdentity(id, cut))
  const isMoved = (id: string, cut: CutRef) =>
    entryFor(id, cut)?.verdict === 'moved' || entryFor(id, cut)?.switched === true

  return {
    bind: (next: AccountSwitchRuntimeHooks) => void (hooks = next),
    active,
    cancelling: (id: string, cut: HostUsageLimitCut) => hooks.cancelling(id, cut),
    hasPending: () => pending.size > 0,
    snapshotPending: (): ReadonlySet<string> => new Set(pending),
    holdsEnd,
    isMoved,
    isSwitchedPending: (id: string, cut: CutRef) =>
      entryFor(id, cut)?.verdict === undefined && entryFor(id, cut)?.switched === true,
    wasSwitched: (id: string, cut: CutRef) =>
      isMoved(id, cut) || entryFor(id, cut)?.switchedAbandoned === true,
    confirmContinued,
    releaseSwitched: (id: string, cut: NonNullable<CutRef>) =>
      abandonSwitched([automaticSwitchCutIdentity(id, cut)]),
    releaseSwitchedExcept: (id: string, keepCut: CutRef) => {
      const keys = pending.size ? bySession.get(id) : undefined
      return keys?.size
        ? abandonSwitched(keys, keepCut ? automaticSwitchCutIdentity(id, keepCut) : undefined)
        : Promise.resolve()
    },
    awaitSwitch,
    recordCandidates,
    reconcilePass,
    releasePending,
    retain,
    clear
  }
}
