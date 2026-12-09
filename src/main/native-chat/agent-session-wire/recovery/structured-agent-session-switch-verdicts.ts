import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { HostUsageLimitCut } from './structured-agent-session-usage-limit-chain'
import {
  cancelsCut,
  isUsageLimitChatOpen,
  usageLimitCutContinuable
} from './structured-agent-session-usage-limit-disposition'
import { usageLimitCutLaunch } from './structured-agent-session-usage-limit-relaunch'
import { automaticSwitchCutIdentity } from '../../../providers/accounts/automatic-account-switch'
import { buildOnwardSwitchCut } from '../../../providers/accounts/automatic-switch-onward-cuts'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult,
  AutomaticSwitchProvider
} from '../../../providers/accounts/automatic-switch-adapter'

export type AccountSwitchVerdict = 'moved' | 'stays'
export type AccountSwitchHold = boolean | 'pending' | 'moved'

export type AccountSwitchRuntimeHooks = {
  running: () => boolean
  cancelling: (id: string, cut: HostUsageLimitCut) => boolean
  readCut: (id: string) => Promise<HostUsageLimitCut | null>
  onHold: () => void
}

type SwitchVerdictEntry = {
  sessionId: string
  turnItemId: string
  verdict?: AccountSwitchVerdict
  waiters: Set<(verdict: AccountSwitchVerdict) => void>
}

export function eligibleAccountSwitchCut(
  deps: StructuredAgentSessionMutationContext['deps'],
  id: string,
  cut: HostUsageLimitCut,
  active: boolean,
  cancelling: (id: string, cut: HostUsageLimitCut) => boolean,
  afterByProvider?: ReadonlyMap<AutomaticSwitchProvider, number>
): AutomaticAccountSwitchCut | null {
  const { store, usageLimitAutoContinue: auto } = deps
  if (!auto?.automaticSwitchAdapters?.size || !active) {
    return null
  }
  const { turnEndedAt } = cut
  const record = store.getRecord(id)
  if (
    cut.chain !== 0 ||
    turnEndedAt === undefined ||
    cut.fence === undefined ||
    !record ||
    record.location.executionHostId !== store.hostId ||
    record.location.wslDistro !== null
  ) {
    return null
  }
  const adapter = auto.automaticSwitchAdapters.get(record.provider)
  const floor = afterByProvider ? afterByProvider.get(record.provider) : adapter?.after()
  if (floor === undefined || !Number.isFinite(floor) || turnEndedAt <= floor) {
    return null
  }
  let entry: AutomaticAccountSwitchCut | undefined
  if (cut.signedOut) {
    entry = buildOnwardSwitchCut(
      id,
      record,
      { ...cut, turnEndedAt },
      automaticSwitchCutIdentity(id, cut),
      adapter
    )
  } else {
    const { home, accountId } = usageLimitCutLaunch(record.launchedAccount, cut.fence)
    if (home) {
      entry = {
        id,
        record,
        cut: { ...cut, turnEndedAt },
        home,
        ...(accountId !== undefined ? { launchedAccountId: accountId } : {})
      }
    }
  }
  if (
    !entry ||
    cancelling(id, cut) ||
    !isUsageLimitChatOpen(store, id) ||
    cancelsCut(record.usageLimitContinueCancel, cut) ||
    auto.isWorkspaceAsleep(record.location.workspaceId, record.location.executionHostId)
  ) {
    return null
  }
  return entry
}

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
    for (const resolve of entry.waiters) {
      resolve(verdict)
    }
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
    existing.verdict = verdict
    pending.delete(key)
    dropSettledForSession(existing.sessionId, key)
    settledBySession.set(existing.sessionId, key)
    resolveWaiters(existing, verdict)
    if (wasPending && verdict === 'stays' && released) {
      released.add(existing.sessionId)
    }
  }

  const notifyReleased = async (released: ReadonlySet<string>) => {
    await Promise.all([...released].map((id) => Promise.resolve(reobserveTurnEnd(id)).catch(warn)))
  }

  const wait = (entry: SwitchVerdictEntry): Promise<AccountSwitchVerdict> =>
    entry.verdict !== undefined
      ? Promise.resolve(entry.verdict)
      : new Promise((resolve) => entry.waiters.add(resolve))

  const holdsEnd = (id: string, cut: HostUsageLimitCut | null | undefined): AccountSwitchHold => {
    if (!cut) {
      return false
    }
    const key = automaticSwitchCutIdentity(id, cut)
    const existing = entries.get(key)
    if (existing) {
      return existing.verdict === 'stays' ? false : (existing.verdict ?? 'pending')
    }
    if (
      !eligibleAccountSwitchCut(deps, id, cut, active(), hooks.cancelling) ||
      !usageLimitCutContinuable(deps, id, cut)
    ) {
      return false
    }
    dropSettledForSession(id, key)
    insert(key, { sessionId: id, turnItemId: cut.turnItemId, waiters: new Set() })
    hooks.onHold()
    return 'pending'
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
      const verdict: AccountSwitchVerdict =
        movedKeys.has(key) || isMovedBySwitch(c.id, c.cut) ? 'moved' : 'stays'
      record(key, c.id, c.cut.turnItemId, verdict, released)
    }
  }

  const reconcilePass = async (
    pendingAtStart: ReadonlySet<string>,
    processedKeys: ReadonlySet<string>,
    deferredKeys: ReadonlySet<string>,
    released: Set<string>
  ) => {
    for (const key of pendingAtStart) {
      const entry = entries.get(key)
      if (
        entry &&
        entry.verdict === undefined &&
        !processedKeys.has(key) &&
        !deferredKeys.has(key)
      ) {
        record(key, entry.sessionId, entry.turnItemId, 'stays', released)
      }
    }
    await notifyReleased(released)
  }

  const releasePending = () => reconcilePass(new Set(pending), new Set(), new Set(), new Set())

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
    pending.forEach((key) => {
      const entry = entries.get(key)
      if (entry) {
        resolveWaiters(entry, 'stays')
      }
    })
    ;[entries, bySession, settledBySession, byTurn, pending].forEach((c) => c.clear())
  }

  return {
    bind: (next: AccountSwitchRuntimeHooks) => void (hooks = next),
    active,
    cancelling: (id: string, cut: HostUsageLimitCut) => hooks.cancelling(id, cut),
    hasPending: () => pending.size > 0,
    snapshotPending: (): ReadonlySet<string> => new Set(pending),
    holdsEnd,
    isMoved: (id: string, cut: { turnItemId: string; resetsAt?: number } | null | undefined) =>
      cut != null && entries.get(automaticSwitchCutIdentity(id, cut))?.verdict === 'moved',
    awaitSwitch,
    recordCandidates,
    reconcilePass,
    releasePending,
    retain,
    clear
  }
}
