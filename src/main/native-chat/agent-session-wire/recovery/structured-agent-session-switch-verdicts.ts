import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { HostUsageLimitCut } from './structured-agent-session-usage-limit-chain'
import {
  cancelsCut,
  isUsageLimitChatOpen,
  usageLimitCutContinuable
} from './structured-agent-session-usage-limit-disposition'
import { usageLimitCutLaunch } from './structured-agent-session-usage-limit-relaunch'
import { automaticSwitchCutIdentity } from '../../../providers/accounts/automatic-account-switch'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult,
  AutomaticSwitchProvider
} from '../../../providers/accounts/automatic-switch-adapter'

export type AccountSwitchVerdict = 'moved' | 'stays'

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
    cut.signedOut ||
    cut.chain !== 0 ||
    turnEndedAt === undefined ||
    cut.fence === undefined ||
    !record ||
    record.location.executionHostId !== store.hostId ||
    record.location.wslDistro !== null
  ) {
    return null
  }
  const floor = afterByProvider
    ? afterByProvider.get(record.provider)
    : auto.automaticSwitchAdapters.get(record.provider)?.after()
  if (floor === undefined || !Number.isFinite(floor) || turnEndedAt <= floor) {
    return null
  }
  const { home, accountId } = usageLimitCutLaunch(record.launchedAccount, cut.fence)
  if (
    !home ||
    cancelling(id, cut) ||
    !isUsageLimitChatOpen(store, id) ||
    cancelsCut(record.usageLimitContinueCancel, cut) ||
    auto.isWorkspaceAsleep(record.location.workspaceId, record.location.executionHostId)
  ) {
    return null
  }
  return {
    id,
    record,
    cut: { ...cut, turnEndedAt },
    home,
    ...(accountId !== undefined ? { launchedAccountId: accountId } : {})
  }
}

/** Owns in-memory per-cut switch verdicts, hold predicates, waiters, and release reconciliation. */
export function createAccountSwitchVerdicts(
  deps: StructuredAgentSessionMutationContext['deps'],
  reobserveTurnEnd: (id: string) => Promise<void>,
  warn: (error: unknown) => void,
  defaultReadCut: (id: string) => Promise<HostUsageLimitCut | null>
) {
  const entries = new Map<string, SwitchVerdictEntry>()
  let hooks: AccountSwitchRuntimeHooks = {
    running: () => true,
    cancelling: () => false,
    readCut: defaultReadCut,
    onHold: () => {}
  }

  const active = () =>
    hooks.running() && deps.usageLimitAutoContinue?.isAccountSwitchingEnabled?.() === true

  const dropSettledForSession = (sessionId: string, keepKey?: string) => {
    for (const [key, entry] of entries) {
      if (entry.sessionId === sessionId && key !== keepKey && entry.verdict !== undefined) {
        entries.delete(key)
      }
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
    if (existing?.verdict === 'moved') {
      return
    }
    if (!existing) {
      dropSettledForSession(sessionId, key)
      entries.set(key, { sessionId, turnItemId, verdict, waiters: new Set() })
      return
    }
    if (existing.verdict === verdict) {
      return
    }
    const wasPending = existing.verdict === undefined
    existing.verdict = verdict
    for (const resolve of existing.waiters) {
      resolve(verdict)
    }
    existing.waiters.clear()
    if (wasPending && verdict === 'stays' && released) {
      released.add(existing.sessionId)
    }
  }

  const notifyReleased = async (released: ReadonlySet<string>) => {
    if (released.size > 0) {
      await Promise.all([...released].map((id) => reobserveTurnEnd(id).catch(warn)))
    }
  }

  const wait = (entry: SwitchVerdictEntry): Promise<AccountSwitchVerdict> =>
    entry.verdict !== undefined
      ? Promise.resolve(entry.verdict)
      : new Promise<AccountSwitchVerdict>((resolve) => {
          entry.waiters.add(resolve)
        })

  const holdsEnd = (id: string, cut: HostUsageLimitCut | null | undefined): boolean => {
    if (!cut) {
      return false
    }
    const key = automaticSwitchCutIdentity(id, cut)
    const existing = entries.get(key)
    if (existing?.verdict === 'stays') {
      return false
    }
    if (existing?.verdict === 'moved') {
      return true
    }
    if (
      !eligibleAccountSwitchCut(deps, id, cut, active(), hooks.cancelling) ||
      !usageLimitCutContinuable(deps, id, cut)
    ) {
      return false
    }
    if (!existing) {
      dropSettledForSession(id, key)
      entries.set(key, { sessionId: id, turnItemId: cut.turnItemId, waiters: new Set() })
      hooks.onHold()
    }
    return true
  }

  const awaitSwitch = async (
    id: string,
    turnItemId: string
  ): Promise<AccountSwitchVerdict | null> => {
    for (const entry of entries.values()) {
      if (entry.sessionId === id && entry.turnItemId === turnItemId) {
        return wait(entry)
      }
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
    const movedKeys = new Set(
      moved
        ? (moved.handled?.length ? moved.handled : [moved]).map((c) =>
            automaticSwitchCutIdentity(c.id, c.cut)
          )
        : []
    )
    for (const c of candidates) {
      const key = automaticSwitchCutIdentity(c.id, c.cut)
      processedKeys.add(key)
      record(
        key,
        c.id,
        c.cut.turnItemId,
        movedKeys.has(key) || isMovedBySwitch(c.id, c.cut) ? 'moved' : 'stays',
        released
      )
    }
  }

  const reconcilePass = async (
    processedKeys: ReadonlySet<string>,
    deferredKeys: ReadonlySet<string>,
    released: Set<string>
  ) => {
    for (const [key, entry] of entries) {
      if (entry.verdict === undefined && !processedKeys.has(key) && !deferredKeys.has(key)) {
        record(key, entry.sessionId, entry.turnItemId, 'stays', released)
      }
    }
    await notifyReleased(released)
  }

  const releasePending = async () => {
    const released = new Set<string>()
    for (const [key, entry] of entries) {
      if (entry.verdict === undefined) {
        record(key, entry.sessionId, entry.turnItemId, 'stays', released)
      }
    }
    await notifyReleased(released)
  }

  const retain = (shown: ReadonlySet<string>) => {
    for (const [key, entry] of entries) {
      if (!shown.has(entry.sessionId)) {
        if (entry.verdict === undefined) {
          for (const resolve of entry.waiters) {
            resolve('stays')
          }
          entry.waiters.clear()
        }
        entries.delete(key)
      }
    }
  }

  const clear = () => {
    for (const entry of entries.values()) {
      if (entry.verdict === undefined) {
        for (const resolve of entry.waiters) {
          resolve('stays')
        }
        entry.waiters.clear()
      }
    }
    entries.clear()
  }

  return {
    bind: (next: AccountSwitchRuntimeHooks) => {
      hooks = next
    },
    active,
    cancelling: (id: string, cut: HostUsageLimitCut) => hooks.cancelling(id, cut),
    hasPending: () => [...entries.values()].some((e) => e.verdict === undefined),
    holdsEnd,
    awaitSwitch,
    recordCandidates,
    reconcilePass,
    releasePending,
    retain,
    clear
  }
}
