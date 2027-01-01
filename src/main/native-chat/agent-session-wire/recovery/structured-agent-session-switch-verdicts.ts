import { automaticSwitchCutIdentity } from '../../../providers/accounts/automatic-account-switch'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import {
  matchesUsageLimitReply,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import { usageLimitCutContinuable } from './structured-agent-session-usage-limit-disposition'
import {
  eligibleAccountSwitchCut,
  switchVerdictCutKey as cutKeyOf
} from './structured-agent-session-switch-eligibility'
import {
  createSwitchVerdictIndex,
  resolveSwitchVerdictWaiters as resolveWaiters,
  switchVerdictTurnKey as turnKey,
  undecidedSwitchHold,
  type AccountSwitchHold,
  type AccountSwitchRuntimeHooks,
  type AccountSwitchVerdict,
  type SwitchVerdictEntry
} from './structured-agent-session-switch-hold'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult
} from '../../../providers/accounts/automatic-switch-adapter'
import {
  AutomaticSwitchContinuationTracker,
  continuedReleaseResult
} from '../../../telemetry/automatic-account-switch-telemetry'
import type { AutomaticAccountSwitchContinuedResult as ContResult } from '#shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'

export { eligibleAccountSwitchCut }
export type { AccountSwitchVerdict, AccountSwitchHold }

type Release = ContResult | 'waiting' | 'blocked'
type CutRef = Pick<HostUsageLimitCut, 'turnItemId' | 'resetsAt' | 'signedOut'> | null | undefined

/** Owns in-memory per-cut switch verdicts, hold predicates, waiters, and release reconciliation. */
export function createAccountSwitchVerdicts(
  context: Pick<StructuredAgentSessionMutationContext, 'deps' | 'now' | 'childWorkOpen'>,
  reobserveTurnEnd: (id: string) => void | Promise<void>,
  warn: (error: unknown) => void,
  defaultReadCut: (id: string) => Promise<HostUsageLimitCut | null>
) {
  const { deps, now } = context
  const continued = new AutomaticSwitchContinuationTracker(now)
  const {
    entries,
    bySession,
    settledBySession,
    byTurn,
    pending,
    insert,
    remove,
    dropSettledForSession
  } = createSwitchVerdictIndex((key) => continued.delete(key))
  let hooks: AccountSwitchRuntimeHooks = {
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
    const wasPending = existing.verdict === undefined || existing.verdict === 'held'
    existing.switched = false
    existing.verdict = verdict
    pending.delete(key)
    dropSettledForSession(existing.sessionId, key)
    settledBySession.set(existing.sessionId, key)
    resolveWaiters(existing, verdict)
    if (wasPending && verdict !== 'moved' && released) {
      released.add(existing.sessionId)
    }
  }

  const markSwitched = (key: string, sessionId: string, turnItemId: string) => {
    const existing = entries.get(key)
    if (existing?.verdict === 'moved' || existing?.switchedAbandoned || existing?.switched) {
      return false
    }
    if (!existing) {
      dropSettledForSession(sessionId, key)
      insert(key, { sessionId, turnItemId, switched: true, waiters: new Set() })
      return true
    }
    existing.blockedSince = undefined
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
    const existing = entries.get(key)
    if (existing && existing.verdict !== 'moved') {
      const report = continued.takeStartReport(key, context.childWorkOpen(id, 'commands'))
      record(key, existing.sessionId, existing.turnItemId, 'moved')
      return report
    }
    return undefined
  }

  const holdExpired = (entry: SwitchVerdictEntry) =>
    now() - (entry.blockedSince ??= now()) >= 60_000

  const abandonSwitched = async (
    keys: Iterable<string>,
    keepKey?: string,
    result: Release = 'not_continued'
  ) => {
    const released = new Set<string>()
    for (const key of keys) {
      const entry = key === keepKey ? undefined : entries.get(key)
      if (entry) {
        // Recheck open work on each regular sweep before reporting a persistent hold.
        if (result === 'blocked' && !holdExpired(entry)) {
          continue
        }
        continued.emit(key, result === 'blocked' ? 'waiting' : result)
      }
      if (entry && (entry.switched || (entry.verdict === 'held' && result !== 'waiting'))) {
        entry.switchedAbandoned = true
        const verdict = result === 'blocked' ? 'held' : 'stays'
        record(key, entry.sessionId, entry.turnItemId, verdict, released)
      }
    }
    if (released.size > 0) {
      await notifyReleased(released)
    }
  }

  const notifyReleased = async (released: ReadonlySet<string>) => {
    await Promise.all([...released].map((id) => Promise.resolve(reobserveTurnEnd(id)).catch(warn)))
  }

  const wait = (entry: SwitchVerdictEntry) =>
    entry.verdict ??
    (entry.blockedSince !== undefined && holdExpired(entry)
      ? 'held'
      : new Promise<AccountSwitchVerdict>((resolve) => entry.waiters.add(resolve)))

  const undecided = (id: string, entry?: SwitchVerdictEntry) => undecidedSwitchHold(deps, id, entry)
  const holdsEnd = (id: string, cut: HostUsageLimitCut | null | undefined): AccountSwitchHold => {
    if (!cut) {
      return false
    }
    const key = cutKeyOf(id, cut)
    const existing = entries.get(key)
    if (existing) {
      return existing.verdict === undefined
        ? undecided(id, existing)
        : existing.verdict === 'moved' && 'moved'
    }
    // Once a continuation is accepted, the journal no longer reports a usage-limit cut, so match by turn id.
    const byTurnKey = !cut.signedOut ? byTurn.get(turnKey(id, cut.turnItemId)) : undefined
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
    insert(key, {
      sessionId: id,
      turnItemId: cut.signedOut?.turnItemId ?? cut.turnItemId,
      waiters: new Set()
    })
    hooks.onHold(id)
    return undecided(id)
  }

  const awaitSwitch = async (
    id: string,
    turnItemId: string
  ): Promise<AccountSwitchVerdict | null> => {
    const key = turnKey(id, turnItemId)
    const cut = byTurn.has(key) ? null : await hooks.readCut(id).catch(() => null)
    const existingKey = byTurn.get(key)
    const existing = existingKey !== undefined ? entries.get(existingKey) : undefined
    if (existing) {
      return wait(existing)
    }
    if (!cut || !matchesUsageLimitReply(cut, turnItemId) || !holdsEnd(id, cut)) {
      return null
    }
    const entry = entries.get(cutKeyOf(id, cut))
    return entry ? wait(entry) : null
  }

  /** Frees what waits for this chat's switch; the switch itself stays undecided. */
  const stopWaiting = (id: string) =>
    bySession.get(id)?.forEach((key) => {
      const entry = entries.get(key)
      if (entry) {
        resolveWaiters(entry, 'stays')
      }
    })

  const recordCandidates = (
    candidates: readonly AutomaticAccountSwitchCut[],
    moved: Extract<AutomaticAccountSwitchResult, AutomaticAccountSwitchCut> | undefined,
    moveFor: (cut: AutomaticAccountSwitchCut) => boolean | 'defer',
    deferredKeys: Set<string>,
    processedKeys: Set<string>,
    released: Set<string>,
    report?: (cut: AutomaticAccountSwitchCut, moved: boolean, key: string) => void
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
      report?.(c, movedCut, automaticSwitchCutIdentity(c.id, c.cut))
      processedKeys.add(key)
      if (movedCut) {
        if (markSwitched(key, c.id, indexedTurn)) {
          transitioned = true
          continued.noteMoved(key, c, movedKeys.has(key) ? moved : undefined)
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
          continued.emit(key, 'not_continued')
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
    ;[entries, bySession, settledBySession, byTurn, pending, continued].forEach((c) => c.clear())
  }

  const entryFor = (id: string, cut: CutRef) =>
    cut == null ? undefined : entries.get(cutKeyOf(id, cut))
  const isMoved = (id: string, cut: CutRef) => {
    const e = entryFor(id, cut)
    return e?.verdict === 'moved' || e?.verdict === 'held' || e?.switched === true
  }
  const releaseSwitched = (id: string, cut: NonNullable<CutRef>, result?: Release) =>
    abandonSwitched([cutKeyOf(id, cut)], undefined, result)
  const failSwitched = (id: string, cut: NonNullable<CutRef>, reason: 'superseded' | 'failed') =>
    releaseSwitched(id, cut, reason === 'failed' ? 'failed_other' : 'not_continued')
  const releaseSwitchedExcept = (id: string, cut: CutRef) => {
    const keep = cut ? cutKeyOf(id, cut) : undefined
    return abandonSwitched(bySession.get(id) ?? [], keep, continuedReleaseResult(cut))
  }

  return {
    bind: (next: AccountSwitchRuntimeHooks) => void (hooks = next),
    active,
    cancelling: (id: string, cut: HostUsageLimitCut) => hooks.cancelling(id, cut),
    deferSchedule(id: string, cut: HostUsageLimitCut): 'defer' {
      holdsEnd(id, cut)
      const entry = entryFor(id, cut)
      // Release notices only. The next sweep must still be able to choose an account.
      if (entry && holdExpired(entry)) {
        resolveWaiters(entry, 'held')
      }
      return 'defer'
    },
    hasPending: () => pending.size > 0,
    snapshotPending: (): ReadonlySet<string> => new Set(pending),
    holdsEnd,
    isMoved,
    isSwitchedPending: (id: string, cut: CutRef) =>
      entryFor(id, cut)?.verdict === undefined && entryFor(id, cut)?.switched === true,
    wasSwitched: (id: string, cut: CutRef) =>
      isMoved(id, cut) || entryFor(id, cut)?.switchedAbandoned === true,
    tracking: (id: string, cut: NonNullable<CutRef>) => continued.has(cutKeyOf(id, cut)),
    confirmContinued,
    releaseSwitched,
    failSwitched,
    releaseSwitchedExcept,
    awaitSwitch,
    stopWaiting,
    recordCandidates,
    reconcilePass,
    releasePending,
    retain,
    clear
  }
}
