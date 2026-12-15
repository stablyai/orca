import { manualSwitchFloorForChild } from './structured-agent-session-manual-switch-floor'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import {
  cancelsCut,
  resolvePublishedUsageLimitState,
  type UsageLimitCutDisposition
} from './structured-agent-session-usage-limit-disposition'
import type { UsageLimitSweepDeps } from './structured-agent-session-host-background'
import {
  switchFreeIdentity as attemptIdentity,
  usageLimitContinueIdentity as identity,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import type { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import type { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
export { subscribeUsageLimitSettings } from './structured-agent-session-usage-limit-pass'
import {
  sendDueUsageLimitContinues,
  sendSwitchedUsageLimitContinue,
  type UsageLimitContinueSendCut as Cut,
  type UsageLimitTrackedAttempt as Attempt
} from './structured-agent-session-usage-limit-send'

export function resolveUsageLimitReadState(args: {
  deps: UsageLimitSweepDeps
  holds: UsageLimitAccountHolds
  attempts: ReadonlyMap<string, Attempt>
  id: string
  active: HostUsageLimitCut | null
  eligible: (id: string, cut: HostUsageLimitCut) => cut is Cut
}): AgentSessionStatusSummary['usageLimitContinue'] {
  const { deps, holds, attempts, id, active, eligible } = args
  const cut = active && !active.signedOut ? holds.withSwitchReset(id, active) : null
  const now = deps.now()
  if (
    !cut ||
    deps.accountSwitch?.history.blocked(id, cut) ||
    !holds.schedulable(id, cut, now) ||
    deps.host.usageLimitAutoContinue?.isSupersededRun?.(id, cut.turnEndedAt)
  ) {
    return undefined
  }
  const record = deps.host.store.getRecord(id)
  return resolvePublishedUsageLimitState({
    cut,
    hold: holds.verdict(id, cut, now),
    cancel: record?.usageLimitContinueCancel,
    attempt: attempts.get(id),
    isEligible: () => eligible(id, cut),
    record,
    auto: deps.host.usageLimitAutoContinue,
    now
  })
}

export async function updateUsageLimitCancel(args: {
  deps: UsageLimitSweepDeps
  holds: UsageLimitAccountHolds
  cold: UsageLimitColdCuts
  activeCut: (id: string, read: HostUsageLimitCut | null) => HostUsageLimitCut | null
  input: { sessionId: string; turnItemId: string; resetsAt: number }
  write: (id: string, cut: { turnItemId: string; resetsAt: number }) => Promise<unknown>
  allowSwitch: boolean
  onChanged?: (sessionId: string) => void
}): Promise<void> {
  const { deps, holds, cold, activeCut, input, write, allowSwitch, onChanged } = args
  await deps.serialize(input.sessionId, async () => {
    const read = activeCut(input.sessionId, await cold.read(input.sessionId, true))
    const cut = read && holds.withSwitchReset(input.sessionId, read)
    const switched = allowSwitch && cut?.resetFromSwitch && cut.turnItemId === input.turnItemId
    if (!cut || (identity(cut) !== identity(input) && !switched)) {
      return
    }
    await write(input.sessionId, { turnItemId: input.turnItemId, resetsAt: input.resetsAt })
    if (allowSwitch) {
      const provider = deps.host.store.getRecord(input.sessionId)?.provider
      const auto = deps.host.usageLimitAutoContinue
      if (provider) {
        manualSwitchFloorForChild(auto?.automaticSwitchAdapters?.get(provider))
      }
      auto?.allowSwitchForCut?.(provider, cut.turnEndedAt)
    }
    deps.publish(input.sessionId)
    onChanged?.(input.sessionId)
  })
}

export function retainUsageLimitShown(args: {
  visible: readonly string[]
  prevShown: ReadonlySet<string>
  told: ReadonlySet<(sessionId?: string) => void>
  attempts: Map<string, Attempt>
  retainables: readonly ({ retain(shown: ReadonlySet<string>): void } | undefined)[]
}): Set<string> {
  const shown = new Set(args.visible)
  for (const id of args.prevShown) {
    if (!shown.has(id)) {
      args.told.forEach((listener) => listener(id))
    }
  }
  for (const id of args.attempts.keys()) {
    if (!shown.has(id)) {
      args.attempts.delete(id)
    }
  }
  args.retainables.forEach((c) => c?.retain(shown))
  return shown
}

export async function publishScheduledUsageLimits(
  deps: UsageLimitSweepDeps,
  cold: UsageLimitColdCuts,
  activeCut: (id: string, read: HostUsageLimitCut | null) => HostUsageLimitCut | null,
  ids: Iterable<string> = deps.sessions.keys()
): Promise<void> {
  for (const id of ids) {
    const cut = deps.sessions.has(id) ? await cold.readForSweep(id) : 'unreadable'
    if (cut !== 'unreadable' && activeCut(id, cut)) {
      deps.publish(id)
    }
  }
}

export type { UsageLimitCutDisposition }

export async function runUsageLimitContinueSweep(args: {
  deps: UsageLimitSweepDeps
  holds: UsageLimitAccountHolds
  cold: UsageLimitColdCuts
  attempts: Map<string, Attempt>
  inFlightSends?: Set<string>
  candidates: Iterable<string>
  scopedIds?: ReadonlySet<string>
  publishAll?: boolean
  resetHoldCaches?: boolean
  activeCut: (id: string, read: HostUsageLimitCut | null) => HostUsageLimitCut | null
  noteLimitReached?: (id: string, read: HostUsageLimitCut | null) => void
  noteLimitedCut: (id: string, read: HostUsageLimitCut | null) => void
  continuable: (id: string, cut: HostUsageLimitCut) => boolean
  eligible: (id: string, cut: HostUsageLimitCut) => cut is Cut
  publishScheduled: () => Promise<void>
  onContinued?: (id: string) => void
  onDeferredSwitchWake?: (ids: ReadonlySet<string>) => void
}): Promise<{
  movedAny: boolean
  movedProviders: ReadonlySet<string>
  discardedIds: readonly string[]
}> {
  const {
    deps,
    holds,
    cold,
    attempts,
    inFlightSends,
    candidates,
    scopedIds,
    publishAll,
    resetHoldCaches,
    activeCut,
    noteLimitReached,
    noteLimitedCut,
    continuable,
    eligible,
    publishScheduled
  } = args
  if (resetHoldCaches !== false) {
    holds.beginPass(deps.now())
  }
  const automatic = deps.accountSwitch?.begin(
    (id, cut) => holds.withSwitchReset(id, cut).resetFromSwitch === true,
    scopedIds,
    args.onDeferredSwitchWake,
    (id, cut) =>
      holds.hasUsableSelection(id, cut) &&
      holds.bindingHolds(id, deps.host, holds.attributionBinding(id)),
    (entry, at) => holds.recovered.note(entry, at, deps.host.usageLimitAutoContinue)
  )
  const due: { id: string; cut: Cut; at: number }[] = []
  const discardedIds: string[] = []
  const manualChecks: Promise<void>[] = []
  for (const id of candidates) {
    if ((!deps.sessions.has(id) && !cold.has(id)) || inFlightSends?.has(id)) {
      continue
    }
    const rawRead = await cold.readForSweep(id)
    const read = rawRead === 'unreadable' ? rawRead : activeCut(id, rawRead)
    if (read === 'unreadable') {
      continue
    }
    await deps.accountSwitch?.releaseSwitchedExcept(id, read)
    if (read) {
      noteLimitReached?.(id, read)
      if (deps.accountSwitch?.history.blocked(id, read)) {
        noteLimitedCut(id, read)
        continue
      }
      if (!deps.accountSwitch?.wasSwitched(id, read)) {
        automatic?.collect(id, read)
      }
      if (!(await holds.attribute(id, deps.host, read, deps.now()))) {
        discardedIds.push(id)
      } else if (holds.hasUsableSelection(id, read)) {
        await deps.accountSwitch?.reconcileWaiting(id, read)
      }
    } else {
      deps.accountSwitch?.history.forget(id)
      holds.clearManualWake(id)
    }
    noteLimitedCut(id, read)
    const cut = read && holds.withSwitchReset(id, read)
    if (!cut || attempts.get(id)?.identity !== attemptIdentity(cut)) {
      attempts.delete(id)
    }
    const attempt = attempts.get(id)
    if (cut && deps.host.usageLimitAutoContinue?.isSupersededRun?.(id, cut.turnEndedAt) === true) {
      const record = deps.host.store.getRecord(id)
      if (record && !cancelsCut(record.usageLimitContinueCancel, cut)) {
        try {
          await deps.serialize(id, async () => {
            const current = activeCut(id, await cold.read(id, true))
            if (
              !current ||
              attemptIdentity(current) !== attemptIdentity(cut) ||
              !deps.host.usageLimitAutoContinue?.isSupersededRun?.(id, current.turnEndedAt)
            ) {
              return
            }
            await deps.host.store.cancelUsageLimitContinue(id, {
              turnItemId: cut.turnItemId,
              resetsAt: cut.resetsAt ?? 0
            })
            deps.publish(id)
          })
        } catch (error) {
          deps.host.logger.warn('failed to persist superseded automation usage-limit cancel', {
            scope: 'usage-limit-continue',
            sessionId: id,
            error
          })
        }
      }
    }
    const releaseNotContinued = () =>
      read && deps.accountSwitch?.isSwitchedPending(id, read)
        ? deps.accountSwitch.releaseSwitched(
            id,
            read,
            read.signedOut ? 'signed_out_onward' : 'not_continued'
          )
        : undefined
    const blocked =
      !cut || !continuable(id, cut) || attempt?.unconfirmed || (attempt?.count ?? 0) >= 5
    const retryAt =
      attempt && attempt.count > 0 ? attempt.at + 60_000 * 2 ** (attempt.count - 1) : 0
    const now = deps.now()
    if (!blocked && now < retryAt) {
      continue
    }
    if (!blocked && read && deps.accountSwitch && holds.movedForCut(id, read)) {
      if ((read.resetsAt ?? Infinity) > now && !holds.hasAuthorizedSelection(id, read)) {
        await releaseNotContinued()
        continue
      }
      if (!deps.accountSwitch.history.admit(id, read, args.onDeferredSwitchWake)) {
        if (args.onContinued) {
          manualChecks.push(deps.accountSwitch.history.retryManualWhenAllowed(id, discardedIds))
        }
        continue
      }
    }
    if (blocked || (holds.askForRelaunchRoom(id, cut, deps.now()), !eligible(id, cut))) {
      await releaseNotContinued()
      continue
    }
    if (holds.ready(id, cut, now)) {
      due.push({ id, cut, at: attempt?.at ?? 0 })
    } else if (read && deps.accountSwitch?.isSwitchedPending(id, read)) {
      await deps.accountSwitch.releaseSwitched(id, read)
    }
  }
  const applied = (await automatic?.apply()) ?? {
    movedAny: false,
    movedProviders: new Set<string>()
  }
  await (publishAll || !scopedIds
    ? publishScheduled()
    : Promise.resolve(scopedIds.forEach((id) => deps.sessions.has(id) && deps.publish(id))))
  await sendDueUsageLimitContinues({
    due,
    deps,
    inFlightSends,
    send: (id, cut) => sendSwitchedUsageLimitContinue({ ...args, id, cut })
  })
  if (manualChecks.length) {
    await Promise.all(manualChecks)
  }
  return { ...applied, discardedIds }
}
