import type { SelectedAccountChats } from './structured-agent-session-usage-limit-selected'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import * as disp from './structured-agent-session-usage-limit-disposition'
import type { UsageLimitSweepDeps } from './structured-agent-session-host-background'
import * as chain from './structured-agent-session-usage-limit-chain'
import type { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import type { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import * as send from './structured-agent-session-usage-limit-send'

type Cut = send.UsageLimitContinueSendCut
type Attempt = send.UsageLimitTrackedAttempt
type Restart = send.UsageLimitRestart
type HostUsageLimitCut = chain.HostUsageLimitCut
export type { UsageLimitCutDisposition } from './structured-agent-session-usage-limit-disposition'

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
  return disp.resolvePublishedUsageLimitState({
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
    if (
      !cut ||
      (chain.usageLimitContinueIdentity(cut) !== chain.usageLimitContinueIdentity(input) &&
        !switched)
    ) {
      return
    }
    await write(input.sessionId, { turnItemId: input.turnItemId, resetsAt: input.resetsAt })
    if (allowSwitch) {
      const provider = deps.host.store.getRecord(input.sessionId)?.provider
      deps.host.usageLimitAutoContinue?.allowSwitchForCut?.(provider, cut.turnEndedAt)
    }
    deps.publish(input.sessionId)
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
  hasRecord: (id: string) => boolean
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
  // Hiding a chat cannot prove an ambiguous continuation was never sent.
  for (const [id, attempt] of args.attempts) {
    if (!shown.has(id) && (!attempt.unconfirmed || !args.hasRecord(id))) {
      args.attempts.delete(id)
    }
  }
  args.retainables.forEach((c) => c?.retain(shown))
  return shown
}

export async function runUsageLimitContinueSweep(args: {
  deps: UsageLimitSweepDeps
  holds: UsageLimitAccountHolds
  cold: UsageLimitColdCuts
  attempts: Map<string, Attempt>
  restarts: Map<string, Restart>
  selected?: SelectedAccountChats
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
  const { deps, holds, cold, attempts, restarts, candidates, scopedIds } = args
  const { activeCut, continuable, eligible, publishScheduled } = args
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
  const due: send.UsageLimitDueEntry[] = []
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
      args.noteLimitReached?.(id, read)
      if (!deps.accountSwitch?.wasSwitched(id, read)) {
        automatic?.collect(id, read)
      }
      await holds.attribute(id, deps.host, read, deps.now())
      if (deps.accountSwitch?.isSwitchedPending(id, read) && !attributionCurrent(id)) {
        continue
      }
    }
    args.noteLimitedCut(id, read?.signedOut || read?.switchOnly ? null : read)
    const cut = read && holds.withSwitchReset(id, read)
    if (!cut || attempts.get(id)?.identity !== chain.attemptIdentity(cut)) {
      attempts.delete(id)
    }
    const attempt = attempts.get(id)
    if (cut && deps.host.usageLimitAutoContinue?.isSupersededRun?.(id, cut.turnEndedAt) === true) {
      const record = deps.host.store.getRecord(id)
      if (record && !disp.cancelsCut(record.usageLimitContinueCancel, cut)) {
        try {
          await deps.serialize(id, async () => {
            const current = activeCut(id, await cold.read(id, true))
            if (
              !current ||
              chain.attemptIdentity(current) !== chain.attemptIdentity(cut) ||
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
    const retryAt =
      attempt && attempt.count > 0 ? attempt.at + 60_000 * 2 ** (attempt.count - 1) : 0
    const selected = args.selected?.take(id, cut)
    if (selected) {
      if (deps.now() >= retryAt) {
        due.push({ kind: 'continue', ...selected })
      }
      continue
    }
    if (cut && rawRead && !cut.signedOut && !cut.switchOnly) {
      const mailWake = deps.updateMailHold?.(id, rawRead, cut, holds, attempts)
      if (mailWake) {
        due.push({
          kind: 'mail',
          id,
          cut: { resetsAt: mailWake.resetsAt },
          at: attempt?.at ?? 0,
          wake: mailWake.wake
        })
      }
    }
    const canTry = cut && continuable(id, cut) && !attempt?.unconfirmed && (attempt?.count ?? 0) < 5
    if (canTry) {
      holds.askForRelaunchRoom(id, cut, deps.now())
    }
    if (!canTry || !eligible(id, cut)) {
      const sw = deps.accountSwitch
      if (read && (sw?.isSwitchedPending(id, read) || sw?.hasPendingContinuation(id, read))) {
        const wait =
          Boolean(canTry) &&
          cut !== null &&
          !disp.waitingForManualContinue(deps, holds, id, cut) &&
          !holds.schedulable(id, cut, deps.now())
        const auth = read.signedOut && (read.signedOut.cause ?? 'signed-out') === 'signed-out'
        const reason =
          attempt?.unconfirmed || (attempt?.count ?? 0) >= 5
            ? 'continue_failed'
            : 'person_or_newer_work'
        await sw.releaseSwitched(
          id,
          read,
          wait ? { deferEmission: true } : auth ? { result: 'signed_out_onward' } : { reason }
        )
      }
      continue
    }
    const now = deps.now()
    if (holds.ready(id, cut, now, retryAt)) {
      due.push({ kind: 'continue', id, cut, at: attempt?.at ?? 0 })
    } else if (now >= retryAt && read && deps.accountSwitch?.isSwitchedPending(id, read)) {
      await deps.accountSwitch.releaseSwitched(id, read, { deferEmission: true })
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
  await send.sendDueUsageLimitContinues({
    due,
    deps,
    restarts,
    send: (id, _cut, entry) =>
      entry.kind === 'mail'
        ? entry.wake()
        : (entry.send?.() ??
          send.sendSwitchedUsageLimitContinue({
            deps,
            holds,
            cold,
            attempts,
            eligible,
            id,
            cut: entry.cut
          }))
  })
  return movedAny ? 'moved' : stale ? 'stale' : undefined
}
