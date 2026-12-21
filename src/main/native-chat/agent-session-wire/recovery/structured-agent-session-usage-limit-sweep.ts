import {
  cutRefForMovedCheck,
  followMove
} from './structured-agent-session-usage-limit-account-cache'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import {
  cancelsCut,
  resolvePublishedUsageLimitState,
  type UsageLimitCutDisposition
} from './structured-agent-session-usage-limit-disposition'
import type { UsageLimitSweepDeps } from './structured-agent-session-host-background'
import {
  attemptIdentity,
  usageLimitRetryAt,
  usageLimitContinueIdentity as identity,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import type { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import type { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import {
  sendDueUsageLimitContinues,
  sendUsageLimitContinue,
  type UsageLimitContinueSendCut as Cut,
  type UsageLimitRestart as Restart,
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
  const cut =
    active && !active.signedOut && !active.switchOnly ? holds.withSwitchReset(id, active) : null
  const now = deps.now()
  if (
    !cut ||
    deps.host.ephemeralSession?.(id) === true ||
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
}): Promise<void> {
  const { deps, holds, cold, activeCut, input, write, allowSwitch } = args
  await deps.serialize(input.sessionId, async () => {
    const read = activeCut(input.sessionId, await cold.read(input.sessionId, true))
    const cut = read && holds.withSwitchReset(input.sessionId, read)
    const switched = allowSwitch && cut?.resetFromSwitch && cut.turnItemId === input.turnItemId
    // A pending refill hides the cut until delivery settles. Cancel only its future retries.
    const target = cut ?? (!allowSwitch && (await deps.pendingRefill?.(input.sessionId)))
    if (target && (switched || identity(target) === identity(input))) {
      await write(input.sessionId, { turnItemId: input.turnItemId, resetsAt: input.resetsAt })
      if (allowSwitch && cut) {
        const provider = deps.host.store.getRecord(input.sessionId)?.provider
        deps.host.usageLimitAutoContinue?.allowSwitchForCut?.(provider, cut.turnEndedAt)
      }
      deps.publish(input.sessionId)
    }
  })
}

export function subscribeUsageLimitSettings(args: {
  subscribe: ((listener: () => void) => () => void) | undefined
  enabled: () => boolean
  switchingOn: () => boolean
  onEnabledChanged: () => void
  onDisabled: () => void
  onPublish: () => void
}): (() => void) | undefined {
  let prev = `${args.enabled()}:${args.switchingOn()}`
  return args.subscribe?.(() => {
    const enabled = args.enabled()
    const switching = args.switchingOn()
    const next = `${enabled}:${switching}`
    if (next !== prev) {
      if (prev.startsWith('true:') !== enabled) {
        args.onEnabledChanged()
      }
      prev = next
      if (!enabled || !switching) {
        args.onDisabled()
      }
      args.onPublish()
    }
  })
}

export function retainUsageLimitShown(args: {
  visible: readonly string[]
  prevShown: ReadonlySet<string>
  onShown?: (id: string) => void
  onHidden?: (id: string) => void
  told: ReadonlySet<(sessionId?: string) => void>
  attempts: Map<string, Attempt>
  retainables: readonly ({ retain(shown: ReadonlySet<string>): void } | undefined)[]
}): Set<string> {
  const shown = new Set<string>()
  for (const id of args.visible) {
    shown.add(id)
    if (!args.prevShown.has(id)) {
      args.onShown?.(id)
    }
  }
  for (const id of args.prevShown) {
    if (!shown.has(id)) {
      args.onHidden?.(id)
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

export function sendSwitchedUsageLimitContinue(
  args: Parameters<typeof sendUsageLimitContinue>[0] & {
    deps: UsageLimitSweepDeps
    cut: Cut & { resetFromSwitch?: true }
  }
): Promise<'superseded' | void> {
  const { deps, holds, id, cut } = args
  const switchCut = cutRefForMovedCheck(cut)
  return sendUsageLimitContinue({
    ...args,
    switched:
      deps.host.store.getRecord(id)?.provider === 'antigravity' &&
      holds.isSwitchedMove(id, cut) &&
      (followMove(deps, id, cut, true) || deps.accountSwitch?.isMoved(id, switchCut) === true),
    onAccepted: () => deps.accountSwitch?.confirmContinued(id, switchCut),
    onTerminalFailure: (r) => deps.accountSwitch?.failSwitched(id, switchCut, r)
  })
}

export type { UsageLimitCutDisposition }

export async function runUsageLimitContinueSweep(args: {
  deps: UsageLimitSweepDeps
  holds: UsageLimitAccountHolds
  cold: UsageLimitColdCuts
  attempts: Map<string, Attempt>
  restarts: Map<string, Restart>
  candidates: Iterable<string>
  scopedIds?: ReadonlySet<string>
  onSwept?: (id: string) => void
  activeCut: (id: string, read: HostUsageLimitCut | null) => HostUsageLimitCut | null
  noteLimitReached?: (id: string, read: HostUsageLimitCut | null) => void
  noteLimitedCut: (id: string, read: HostUsageLimitCut | null) => void
  continuable: (id: string, cut: HostUsageLimitCut) => boolean
  eligible: (id: string, cut: HostUsageLimitCut) => cut is Cut
  publishScheduled: () => Promise<void>
}): Promise<'moved' | 'stale' | undefined> {
  const {
    deps,
    holds,
    cold,
    attempts,
    restarts,
    candidates,
    scopedIds,
    activeCut,
    noteLimitReached,
    noteLimitedCut,
    continuable,
    eligible,
    publishScheduled
  } = args
  holds.beginPass(deps.now())
  let stale = false
  const attributionCurrent = (id: string) => {
    const current = holds.bindingHolds(id, deps.host, holds.attributionBinding(id))
    stale ||= !current
    return current
  }
  const automatic = deps.accountSwitch?.begin(
    (id, cut) => continuable(id, cut) && holds.movedAndDue(id, cut, deps.now()),
    attributionCurrent,
    scopedIds
  )
  const due: Parameters<typeof sendDueUsageLimitContinues>[0]['due'] = []
  for (const id of candidates) {
    if (!deps.sessions.has(id) && !cold.has(id)) {
      continue
    }
    const rawRead = await cold.readForSweep(id)
    if (rawRead === 'unreadable') {
      continue
    }
    args.onSwept?.(id)
    const read = activeCut(id, rawRead)
    await deps.accountSwitch?.releaseSwitchedExcept(id, read)
    if (read) {
      noteLimitReached?.(id, read)
      if (!deps.accountSwitch?.wasSwitched(id, read)) {
        automatic?.collect(id, read)
      }
      await holds.attribute(id, deps.host, read, deps.now())
      if (deps.accountSwitch?.isSwitchedPending(id, read) && !attributionCurrent(id)) {
        continue
      }
    }
    noteLimitedCut(id, read?.signedOut || read?.switchOnly ? null : read)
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
    const canTry = cut && continuable(id, cut) && !attempt?.unconfirmed && (attempt?.count ?? 0) < 5
    if (canTry) {
      holds.askForRelaunchRoom(id, cut, deps.now())
    }
    if (!canTry || !eligible(id, cut)) {
      if (read && deps.accountSwitch?.isSwitchedPending(id, read)) {
        const signedOut = read.signedOut && (read.signedOut.cause ?? 'signed-out') === 'signed-out'
        const reason = signedOut ? 'signed_out_onward' : 'not_continued'
        await deps.accountSwitch.releaseSwitched(id, read, reason)
      }
      continue
    }
    const retryAt = usageLimitRetryAt(attempt)
    const now = deps.now()
    const verdict = holds.verdict(id, cut, now)
    if (holds.ready(id, cut, now, retryAt, verdict)) {
      if (!verdict.verifyCodexRefill || cold.canVerifyRefill(id)) {
        const check = () =>
          cold.canVerifyRefill(id) && !!holds.verdict(id, cut, deps.now()).verifyCodexRefill
        due.push({ id, cut, at: attempt?.at ?? 0, early: verdict.verifyCodexRefill && check })
      }
    } else if (now >= retryAt && read && deps.accountSwitch?.isSwitchedPending(id, read)) {
      await deps.accountSwitch.releaseSwitched(id, read)
    }
  }
  const movedAny = (await automatic?.apply()) === true
  if (scopedIds) {
    for (const id of scopedIds) {
      if (deps.sessions.has(id)) {
        deps.publish(id)
      }
    }
  } else {
    await publishScheduled()
  }
  await sendDueUsageLimitContinues({
    due,
    deps,
    restarts,
    send: (id, cut) =>
      sendSwitchedUsageLimitContinue({ deps, holds, cold, attempts, eligible, id, cut })
  })
  return movedAny ? 'moved' : stale ? 'stale' : undefined
}
