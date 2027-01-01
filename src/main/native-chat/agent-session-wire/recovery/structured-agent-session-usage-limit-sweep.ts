import type { SelectedAccountChats } from './structured-agent-session-usage-limit-selected'
import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import * as disp from './structured-agent-session-usage-limit-disposition'
import type { NativeChatResetContinueTracker } from '../../../telemetry/native-chat-reset-continue-telemetry'
import type { UsageLimitSweepDeps } from './structured-agent-session-host-background'
import {
  attemptIdentity,
  USAGE_LIMIT_CONTINUE_CHAIN_LIMIT,
  usageLimitContinueIdentity as identity,
  type HostUsageLimitCut,
  type SwitchReset
} from './structured-agent-session-usage-limit-chain'
import type { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import type { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import { isSignedOutContinueAllowed } from '../../../providers/accounts/automatic-switch-onward'
import * as send from './structured-agent-session-usage-limit-send'

export function resolveUsageLimitReadState(args: {
  deps: UsageLimitSweepDeps
  holds: UsageLimitAccountHolds
  attempts: ReadonlyMap<string, send.UsageLimitTrackedAttempt>
  id: string
  active: HostUsageLimitCut | null
  eligible: (id: string, cut: HostUsageLimitCut) => cut is send.UsageLimitContinueSendCut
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
    // Keep the stored reset on published state: the one unnamed early try never frees queued sends.
    hold: holds.verdict(id, { ...cut, chain: Math.max(cut.chain, 1) }, now),
    cancel: record?.usageLimitContinueCancel,
    attempt: attempts.get(id),
    isEligible: () => deps.host.chatPaused?.(id) !== true && eligible(id, cut),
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
}): Promise<'cancelled' | 'not_scheduled'> {
  const { deps, holds, cold, activeCut, input, write, allowSwitch } = args
  return await deps.serialize(input.sessionId, async () => {
    const read = activeCut(input.sessionId, await cold.read(input.sessionId, true))
    const cut = read && holds.withSwitchReset(input.sessionId, read)
    const matches = allowSwitch
      ? Boolean(
          cut &&
          (identity(cut) === identity(input) ||
            (cut.resetFromSwitch && cut.turnItemId === input.turnItemId))
        )
      : Boolean(cut && disp.cancelsCut(input, cut))
    if (!cut || !matches) {
      return 'not_scheduled'
    }
    const resetsAt =
      !allowSwitch && (cut.resetsAt === undefined || cut.resetFromSwitch) ? 0 : input.resetsAt
    await write(input.sessionId, { turnItemId: input.turnItemId, resetsAt })
    if (allowSwitch) {
      const provider = deps.host.store.getRecord(input.sessionId)?.provider
      deps.host.usageLimitAutoContinue?.allowSwitchForCut?.(provider, cut.turnEndedAt)
    }
    deps.publish(input.sessionId)
    return 'cancelled'
  })
}

export async function listScheduledUsageLimits(args: {
  deps: UsageLimitSweepDeps
  holds: UsageLimitAccountHolds
  cold: UsageLimitColdCuts
  activeCut: (id: string, read: HostUsageLimitCut | null) => HostUsageLimitCut | null
  readState: (
    id: string,
    read: HostUsageLimitCut | null
  ) => AgentSessionStatusSummary['usageLimitContinue']
  filter?: (sessionId: string) => boolean
}) {
  const { deps, holds, cold, activeCut, readState, filter } = args
  const open = disp.openUsageLimitChats(deps.host.store)
  const scoped = filter ? open.filter(filter) : open
  const unread = scoped.filter((id) => !deps.sessions.has(id) && !cold.has(id))
  let incomplete = false
  let skipped: ReadonlySet<string> | undefined
  if (unread.length > 0 && deps.readUsageLimitCandidates) {
    try {
      const matched = await deps.readUsageLimitCandidates(unread)
      if (matched !== null) {
        const keep = new Set(matched)
        skipped = new Set(unread.filter((id) => !keep.has(id)))
      }
    } catch {
      incomplete = true
    }
  }
  const continues: {
    sessionId: string
    turnItemId: string
    resetsAt: number
    continuesAt: number
  }[] = []
  for (const id of scoped) {
    if (skipped?.has(id)) {
      continue
    }
    if (!deps.sessions.has(id) && !cold.has(id)) {
      try {
        await cold.read(id, true)
      } catch {
        incomplete = true
        continue
      }
      if (!deps.sessions.has(id) && !cold.has(id)) {
        incomplete = true
        continue
      }
    }
    const raw = await cold.readForSweep(id, false)
    if (raw === 'unreadable') {
      incomplete = true
      continue
    }
    const active = activeCut(id, raw)
    if (active && !holds.attributionBinding(id)) {
      await holds.attribute(id, deps.host, active, deps.now())
    }
    const shown = readState(id, raw)
    if (shown?.state === 'scheduled') {
      continues.push({
        sessionId: id,
        turnItemId: shown.turnItemId,
        resetsAt: shown.resetsAt,
        continuesAt: shown.switchResetAt ?? shown.continueAt ?? shown.resetsAt
      })
    }
  }
  continues.sort((a, b) => a.continuesAt - b.continuesAt || a.sessionId.localeCompare(b.sessionId))
  return incomplete ? { continues, incomplete: true as const } : { continues }
}

export function retainUsageLimitShown(args: {
  visible: readonly string[]
  prevShown: ReadonlySet<string>
  onShown?: (id: string) => void
  onHidden?: (id: string) => void
  told: ReadonlySet<(sessionId?: string) => void>
  attempts: Map<string, send.UsageLimitTrackedAttempt>
  owed?: Map<string, string | undefined>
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
  args.owed?.forEach((_, id) => shown.has(id) || args.owed!.delete(id))
  args.retainables.forEach((c) => c?.retain(shown))
  return shown
}

function deferSwitchForChildWork(
  sw: UsageLimitSweepDeps['accountSwitch'],
  id: string,
  read: HostUsageLimitCut | null
) {
  if (read && sw?.active() && sw.isSwitchedPending(id, read)) {
    return sw.releaseSwitched(id, read, 'blocked')
  }
  return undefined
}

function recordOwedUsageLimitCut(args: {
  deps: UsageLimitSweepDeps
  holds: UsageLimitAccountHolds
  owed?: Map<string, string | undefined>
  onOwedChange?: (id: string) => void
  id: string
  cut: (HostUsageLimitCut & SwitchReset) | null
  cutId: string | undefined
  attempt: send.UsageLimitTrackedAttempt | undefined
}): boolean {
  const { deps, holds, owed, onOwedChange, id, cut, cutId, attempt } = args
  const schedulable = Boolean(
    cut &&
    disp.canRetryUsageLimitAttempt(attempt) &&
    disp.usageLimitCutStanding(deps.host, id, cut) &&
    isSignedOutContinueAllowed(deps.host, id, cut) &&
    holds.schedulable(id, cut, deps.now())
  )
  // Before the pause check: a paused or sleeping chat still gives up.
  if (owed && (cut || owed.has(id))) {
    const next = schedulable ? cutId : undefined
    if (!owed.has(id) || owed.get(id) !== next) {
      owed.set(id, next)
      onOwedChange?.(id)
    }
  }
  return schedulable
}

function clearExhaustedOwedUsageLimitCuts(
  due: readonly send.UsageLimitDueEntry[],
  attempts: ReadonlyMap<string, send.UsageLimitTrackedAttempt>,
  owed: Map<string, string | undefined> | undefined,
  onOwedChange: ((id: string) => void) | undefined
): void {
  if (!owed) {
    return
  }
  for (const entry of due) {
    if (
      entry.kind === 'continue' &&
      !disp.canRetryUsageLimitAttempt(attempts.get(entry.id)) &&
      (!owed.has(entry.id) || owed.get(entry.id) !== undefined)
    ) {
      owed.set(entry.id, undefined)
      onOwedChange?.(entry.id)
    }
  }
}

export async function runUsageLimitContinueSweep(args: {
  deps: UsageLimitSweepDeps
  holds: UsageLimitAccountHolds
  cold: UsageLimitColdCuts
  attempts: Map<string, send.UsageLimitTrackedAttempt>
  restarts: Map<string, send.UsageLimitRestart>
  selected?: SelectedAccountChats
  candidates: Iterable<string>
  scopedIds?: ReadonlySet<string>
  onSwept?: (id: string) => void
  /** The cut Orca would still continue in each chat; a change wakes whoever waits for it. */
  owed?: Map<string, string | undefined>
  onOwedChange?: (id: string) => void
  activeCut: (id: string, read: HostUsageLimitCut | null) => HostUsageLimitCut | null
  noteLimitReached?: (id: string, read: HostUsageLimitCut | null) => void
  noteLimitedCut: (id: string, read: HostUsageLimitCut | null) => void
  continuable: (id: string, cut: HostUsageLimitCut) => boolean
  eligible: (
    id: string,
    cut: HostUsageLimitCut,
    schedulable?: boolean
  ) => cut is send.UsageLimitContinueSendCut
  resetContinue?: NativeChatResetContinueTracker
  publishScheduled: () => Promise<void>
}): Promise<'moved' | 'stale' | undefined> {
  const { deps, holds, cold, attempts, restarts, candidates, scopedIds, resetContinue } = args
  const { activeCut, continuable, eligible, publishScheduled } = args
  holds.beginPass(deps.now())
  resetContinue?.beginPass(scopedIds)
  let stale = false
  const attributionCurrent = (id: string) => {
    const current = holds.bindingHolds(id, deps.host, holds.attributionBinding(id))
    stale ||= !current
    return current
  }
  const automatic = deps.accountSwitch?.begin(
    (id, cut) => continuable(id, cut) && holds.movedAndDue(id, cut, deps.now()),
    attributionCurrent,
    scopedIds,
    (id, cut) => continuable(id, cut) && holds.spentHost(id, cut, deps.now())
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
    resetContinue?.observe(id, read)
    await deps.accountSwitch?.releaseSwitchedExcept(id, read)
    let childWorkActive: boolean | undefined
    if (read) {
      args.noteLimitReached?.(id, read)
      const candidate = !deps.accountSwitch?.wasSwitched(id, read) && automatic?.collect(id, read)
      childWorkActive = await holds.attribute(id, deps.host, read, deps.now())
      if (candidate) {
        candidate.childWorkActive = childWorkActive
      }
      if (deps.accountSwitch?.isSwitchedPending(id, read) && !attributionCurrent(id)) {
        resetContinue?.report(id, 'switch_pending')
        continue
      }
    }
    args.noteLimitedCut(id, read?.signedOut || read?.switchOnly ? null : read)
    const cut = read && holds.withSwitchReset(id, read)
    const cutId = cut ? attemptIdentity(cut) : undefined
    // A pending targeted send temporarily hides its cut until the journal settles it.
    const prior = attempts.get(id)
    if (cut ? prior?.identity !== cutId : !prior?.targeted) {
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
              attemptIdentity(current) !== cutId ||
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
    const schedulable = recordOwedUsageLimitCut({
      deps,
      holds,
      owed: args.owed,
      onOwedChange: args.onOwedChange,
      id,
      cut,
      cutId,
      attempt
    })
    const retryAt =
      attempt && attempt.count > 0 ? attempt.at + 60_000 * 2 ** (attempt.count - 1) : 0
    const paused = read !== null && deps.host.chatPaused?.(id) === true
    const selected = !paused && args.selected?.take(id, cut, (g) => resetContinue?.report(id, g))
    if (selected) {
      if (deps.now() >= retryAt) {
        due.push({ kind: 'continue', ...selected })
      } else {
        resetContinue?.report(id, 'send_refused')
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
    // Its account may still switch; the continue, and what waits for it, stay for Resume.
    if (paused) {
      continue
    }
    const cont = Boolean(cut && continuable(id, cut))
    const chainLim = Boolean(
      cut &&
      !cont &&
      cut.chain >= USAGE_LIMIT_CONTINUE_CHAIN_LIMIT &&
      continuable(id, { ...cut, chain: 0 })
    )
    const canTry = cont && disp.canRetryUsageLimitAttempt(attempt)
    if (read && (cont || chainLim)) {
      resetContinue?.observe(id, read, true)
    }
    const sw = deps.accountSwitch
    const deferred = childWorkActive && canTry && deferSwitchForChildWork(sw, id, read)
    if (deferred) {
      await deferred
      resetContinue?.report(id, 'switch_pending')
      continue
    }
    if (cut && canTry) {
      holds.askForRelaunchRoom(id, cut, deps.now())
    }
    if (!cut || !canTry || !eligible(id, cut, schedulable)) {
      let gate: 'switch_pending' | 'not_eligible' | undefined
      const manual = () =>
        (gate ??=
          cut && disp.waitingForManualContinue(deps, holds, id, cut)
            ? 'switch_pending'
            : 'not_eligible')
      if (cut) {
        resetContinue?.report(
          id,
          !cont ? (chainLim ? 'chain_limit' : 'ended') : !canTry ? 'send_refused' : manual
        )
      }
      if (read && (sw?.isSwitchedPending(id, read) || sw?.tracking(id, read))) {
        const signedOut = read.signedOut && (read.signedOut.cause ?? 'signed-out') === 'signed-out'
        const waiting = canTry && manual() === 'not_eligible'
        const reason = signedOut ? 'signed_out_onward' : 'not_continued'
        await sw.releaseSwitched(id, read, waiting ? 'waiting' : reason)
      }
      continue
    }
    const now = deps.now()
    const readiness = disp.usageLimitContinueReadiness(
      deps.host.store,
      holds,
      attempts,
      id,
      cut,
      now,
      { retryAt }
    )
    if (readiness === 'ready') {
      due.push({ kind: 'continue', id, cut, at: attempt?.at ?? 0 })
    } else {
      resetContinue?.report(id, readiness)
      if (now >= retryAt && read && deps.accountSwitch?.isSwitchedPending(id, read)) {
        await deps.accountSwitch.releaseSwitched(id, read, 'waiting')
      }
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
  const sendCtx = { deps, holds, cold, attempts, eligible }
  const sendContinue = (id: string, cut: send.UsageLimitContinueSendCut) => {
    const binding = holds.attributionBinding(id)
    let early: 'named' | 'unnamed' | undefined
    try {
      early = holds.verdict(id, cut, deps.now()).early
    } catch {}
    const onResetGate = (g: Parameters<NativeChatResetContinueTracker['report']>[1]) =>
      resetContinue?.report(id, g, holds.attributionBinding(id) === binding ? early : undefined)
    return send.sendSwitchedUsageLimitContinue({ ...sendCtx, id, cut, onResetGate })
  }
  await send.sendDueUsageLimitContinues({
    due,
    deps,
    restarts,
    onDeferred: (entry, reason) =>
      entry.kind === 'continue' && resetContinue?.report(entry.id, reason),
    send: (id, _cut, entry) =>
      entry.kind === 'mail' ? entry.wake() : (entry.send?.() ?? sendContinue(id, entry.cut))
  })
  clearExhaustedOwedUsageLimitCuts(due, attempts, args.owed, args.onOwedChange)
  resetContinue?.finishPass(scopedIds)
  return movedAny ? 'moved' : stale ? 'stale' : undefined
}
