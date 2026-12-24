import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { HostUsageLimitCut } from './structured-agent-session-usage-limit-chain'
import { usageLimitCutContinuable } from './structured-agent-session-usage-limit-disposition'
import {
  eligibleAccountSwitchCut,
  switchVerdictCutKey as cutKeyOf
} from './structured-agent-session-switch-eligibility'
import * as hold from './structured-agent-session-switch-hold'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult
} from '../../../providers/accounts/automatic-switch-adapter'
import * as tel from '../../../telemetry/automatic-account-switch-telemetry'
import type * as sch from '../../../../shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'

export { eligibleAccountSwitchCut }
export type {
  AccountSwitchVerdict,
  AccountSwitchHold,
  AccountSwitchRuntimeHooks
} from './structured-agent-session-switch-hold'

type CutRef = Pick<HostUsageLimitCut, 'turnItemId' | 'resetsAt' | 'signedOut'> | null | undefined
type ContResult = sch.AutomaticAccountSwitchContinuedResult
type ReleaseOpts = {
  result?: ContResult
  reason?: sch.AutomaticAccountSwitchReason
  deferEmission?: boolean
}

/** Owns in-memory per-cut switch verdicts, hold predicates, waiters, and release reconciliation. */
export function createAccountSwitchVerdicts(
  context: Pick<StructuredAgentSessionMutationContext, 'deps' | 'now'>,
  reobserveTurnEnd: (id: string) => void | Promise<void>,
  warn: (error: unknown) => void,
  defaultReadCut: (id: string) => Promise<HostUsageLimitCut | null>
) {
  const { deps, now } = context
  const continued = new tel.AutomaticSwitchContinuationTracker(now)
  const idx = hold.createSwitchVerdictIndex((key) => continued.delete(key))
  const { entries, bySession, settledBySession, byTurn, pending, insert, remove } = idx
  let hooks: hold.AccountSwitchRuntimeHooks = {
    running: () => true,
    cancelling: () => false,
    readCut: defaultReadCut,
    onHold: () => {}
  }

  const active = () =>
    hooks.running() && deps.usageLimitAutoContinue?.isAccountSwitchingEnabled?.() === true

  const record = (
    key: string,
    sessionId: string,
    turnItemId: string,
    verdict: hold.AccountSwitchVerdict,
    released?: Set<string>
  ) => {
    const existing = entries.get(key)
    if (existing?.verdict === 'moved' || existing?.verdict === verdict) {
      return
    }
    if (!existing) {
      idx.dropSettledForSession(sessionId, key)
      insert(key, { sessionId, turnItemId, verdict, waiters: new Set() })
      return
    }
    const wasPending = existing.verdict === undefined
    existing.switched = false
    existing.verdict = verdict
    pending.delete(key)
    idx.dropSettledForSession(existing.sessionId, key)
    settledBySession.set(existing.sessionId, key)
    hold.resolveSwitchVerdictWaiters(existing, verdict)
    if (wasPending && verdict === 'stays' && released) {
      released.add(existing.sessionId)
    }
  }

  const markSwitched = (key: string, sessionId: string, turnItemId: string) => {
    const existing = entries.get(key)
    if (existing?.verdict === 'moved' || existing?.switchedAbandoned || existing?.switched) {
      return false
    }
    if (!existing) {
      idx.dropSettledForSession(sessionId, key)
      insert(key, { sessionId, turnItemId, switched: true, waiters: new Set() })
      return true
    }
    existing.switched = true
    if (existing.verdict !== undefined) {
      existing.verdict = undefined
      if (settledBySession.get(existing.sessionId) === key) {
        settledBySession.delete(existing.sessionId)
      }
      pending.add(key)
    }
    return true
  }

  const confirmContinued = (id: string, cut: NonNullable<CutRef>) => {
    const key = cutKeyOf(id, cut)
    continued.emit(key, 'turn_started')
    const e = entries.get(key)
    if (e && e.verdict !== 'moved' && !e.switchedAbandoned) {
      record(key, e.sessionId, e.turnItemId, 'moved')
    }
  }

  const abandonSwitched = async (
    keys: Iterable<string>,
    keepKey?: string,
    result: ContResult = 'not_continued',
    reason?: sch.AutomaticAccountSwitchReason,
    defer = false
  ) => {
    const released = new Set<string>()
    for (const key of keys) {
      if (key === keepKey) {
        continue
      }
      if (!defer) {
        continued.emit(key, result, reason)
      }
      const e = entries.get(key)
      if (e && e.verdict === undefined && e.switched) {
        e.switchedAbandoned = true
        record(key, e.sessionId, e.turnItemId, 'stays', released)
      }
    }
    if (released.size > 0) {
      await notifyReleased(released)
    }
  }

  const notifyReleased = async (released: ReadonlySet<string>) => {
    await Promise.all([...released].map((id) => Promise.resolve(reobserveTurnEnd(id)).catch(warn)))
  }

  const wait = (entry: hold.SwitchVerdictEntry): Promise<hold.AccountSwitchVerdict> =>
    entry.verdict !== undefined
      ? Promise.resolve(entry.verdict)
      : new Promise((resolve) => entry.waiters.add(resolve))

  const undecided = (id: string, entry?: hold.SwitchVerdictEntry) =>
    hold.undecidedSwitchHold(deps, id, entry)
  const holdsEnd = (id: string, cut: HostUsageLimitCut | null | undefined) => {
    if (!cut) {
      return false
    }
    const key = cutKeyOf(id, cut)
    const existing = entries.get(key)
    if (existing) {
      return existing.verdict === 'stays' ? false : (existing.verdict ?? undecided(id, existing))
    }
    // Once a continuation is accepted, the journal no longer reports a usage-limit cut, so match by turn id.
    const tk = !cut.signedOut ? hold.switchVerdictTurnKey(id, cut.turnItemId) : undefined
    const byTurnKey = tk !== undefined ? byTurn.get(tk) : undefined
    if (byTurnKey !== undefined && entries.get(byTurnKey)?.verdict === 'moved') {
      return 'moved'
    }
    const elig = eligibleAccountSwitchCut(deps, id, cut, active(), hooks.cancelling)
    if (!elig || !usageLimitCutContinuable(deps, id, cut)) {
      return false
    }
    idx.dropSettledForSession(id, key)
    const turnItemId = cut.signedOut?.turnItemId ?? cut.turnItemId
    insert(key, { sessionId: id, turnItemId, waiters: new Set() })
    hooks.onHold(id)
    return undecided(id)
  }

  const awaitSwitch = async (id: string, turnItemId: string) => {
    const key = hold.switchVerdictTurnKey(id, turnItemId)
    const cut = byTurn.has(key) ? null : await hooks.readCut(id).catch(() => null)
    const existingKey = byTurn.get(key)
    const existing = existingKey !== undefined ? entries.get(existingKey) : undefined
    if (existing) {
      return wait(existing)
    }
    const matchesTurn = cut?.turnItemId === turnItemId || cut?.signedOut?.turnItemId === turnItemId
    if (!cut || !matchesTurn || !holdsEnd(id, cut)) {
      return null
    }
    const entry = entries.get(cutKeyOf(id, cut))
    return entry ? wait(entry) : null
  }

  const recordCandidates = (
    candidates: readonly AutomaticAccountSwitchCut[],
    moved: Extract<AutomaticAccountSwitchResult, AutomaticAccountSwitchCut> | undefined,
    moveFor: (cut: AutomaticAccountSwitchCut) => boolean | 'defer',
    deferredKeys: Set<string>,
    processedKeys: Set<string>,
    released: Set<string>,
    movedOut?: Set<string>
  ) => {
    let transitioned = false
    const movedList = moved ? (moved.handled?.length ? moved.handled : [moved]) : []
    const movedKeys = new Set(movedList.map((c) => cutKeyOf(c.id, c.cut)))
    for (const c of candidates) {
      const key = cutKeyOf(c.id, c.cut)
      const indexedTurn = c.cut.signedOut?.turnItemId ?? c.cut.turnItemId
      const movedCut = movedKeys.has(key) || moveFor(c)
      if (movedCut === 'defer') {
        deferredKeys.add(key)
        continue
      }
      processedKeys.add(key)
      if (movedCut) {
        movedOut?.add(key)
        transitioned = markSwitched(key, c.id, indexedTurn) || transitioned
        if (movedKeys.has(key) && entries.get(key)?.switched) {
          continued.noteMoved(key, c, moved)
        }
      } else {
        record(key, c.id, indexedTurn, 'stays', released)
      }
    }
    return transitioned
  }

  const reconcilePass = async (
    pendingAtStart: ReadonlySet<string>,
    processedKeys: ReadonlySet<string>,
    deferredKeys: ReadonlySet<string>,
    released: Set<string>,
    options: { scopedSessionIds?: ReadonlySet<string> } = {}
  ) => {
    const scope = options.scopedSessionIds
    for (const key of pendingAtStart) {
      const e = entries.get(key)
      const ok = e && e.verdict === undefined && !e.switched && (!scope || scope.has(e.sessionId))
      if (ok && !processedKeys.has(key) && !deferredKeys.has(key)) {
        record(key, e.sessionId, e.turnItemId, 'stays', released)
      }
    }
    await notifyReleased(released)
  }

  const releasePending = (scopedSessionIds?: ReadonlySet<string>) =>
    reconcilePass(new Set(pending), new Set(), new Set(), new Set(), { scopedSessionIds })

  const retain = (shown: ReadonlySet<string>) => {
    for (const [sessionId, keys] of bySession) {
      if (shown.has(sessionId)) {
        continue
      }
      for (const key of keys) {
        const entry = entries.get(key)
        continued.emit(key, 'not_continued', 'person_or_newer_work')
        if (entry && entry.verdict === undefined) {
          hold.resolveSwitchVerdictWaiters(entry, 'stays')
        }
        remove(key)
      }
    }
  }

  const clear = () => {
    pending.forEach((key) => entries.get(key)?.waiters.forEach((resolve) => resolve('stays')))
    ;[entries, bySession, settledBySession, byTurn, pending, continued].forEach((c) => c.clear())
  }

  const entryFor = (id: string, cut: CutRef) => (cut ? entries.get(cutKeyOf(id, cut)) : undefined)
  const isMoved = (id: string, cut: CutRef) => {
    const e = entryFor(id, cut)
    return e?.verdict === 'moved' || e?.switched === true
  }
  const releaseSwitched = (id: string, cut: NonNullable<CutRef>, opts?: ReleaseOpts) => {
    const res = opts?.result ?? 'not_continued'
    const why = opts?.reason ?? (res === 'not_continued' ? 'person_or_newer_work' : undefined)
    return abandonSwitched([cutKeyOf(id, cut)], undefined, res, why, opts?.deferEmission === true)
  }
  const failSwitched = (id: string, cut: NonNullable<CutRef>, reason: 'superseded' | 'failed') =>
    releaseSwitched(id, cut, {
      reason: reason === 'failed' ? 'continue_failed' : 'person_or_newer_work'
    })
  const releaseSwitchedExcept = (id: string, keepCut: CutRef) => {
    const keys = pending.size || continued.hasPending() ? bySession.get(id) : undefined
    const rel = keys?.size ? tel.continuedReleaseResult(keepCut) : undefined
    const keep = keepCut ? cutKeyOf(id, keepCut) : undefined
    return rel ? abandonSwitched(keys!, keep, rel.result, rel.reason) : Promise.resolve()
  }
  const isSwitchedPending = (id: string, cut: CutRef) => {
    const e = entryFor(id, cut)
    return e?.verdict === undefined && e?.switched === true
  }
  const hasPendingContinuation = (id: string, cut: CutRef) =>
    cut != null && continued.has(cutKeyOf(id, cut))
  const wasSwitched = (id: string, cut: CutRef) =>
    isMoved(id, cut) || entryFor(id, cut)?.switchedAbandoned === true

  return {
    bind: (next: hold.AccountSwitchRuntimeHooks) => void (hooks = next),
    active,
    cancelling: (id: string, cut: HostUsageLimitCut) => hooks.cancelling(id, cut),
    hasPending: () => pending.size > 0,
    snapshotPending: (): ReadonlySet<string> => new Set(pending),
    holdsEnd,
    isMoved,
    isSwitchedPending,
    hasPendingContinuation,
    wasSwitched,
    confirmContinued,
    releaseSwitched,
    failSwitched,
    releaseSwitchedExcept,
    awaitSwitch,
    recordCandidates,
    reconcilePass,
    releasePending,
    retain,
    clear
  }
}
