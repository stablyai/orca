import { UsageLimitTarget } from './structured-agent-session-usage-limit-target'
import {
  cutRefForMovedCheck,
  followMove
} from './structured-agent-session-usage-limit-account-cache'
import type { UsageLimitSweepDeps } from './structured-agent-session-host-background'
import type {
  ContinueStartReport,
  UsageLimitContinueDeps
} from './structured-agent-session-usage-limit-continue-deps'
import { AgentSessionPreDispatchError } from '../operations/structured-agent-session-operation-settlement'
import {
  atQuota,
  attemptIdentity,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import { RestartContinuationSupersededError } from './structured-agent-session-restart-continuation'
import type { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import type { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import { usageLimitContinueMutation } from './structured-agent-session-usage-limit-continue-message'
import {
  activeUsageLimitCut,
  usageLimitContinueReadiness,
  type UsageLimitContinueAttempt
} from './structured-agent-session-usage-limit-disposition'
import type { ResetContinueGate } from '../../../telemetry/native-chat-reset-continue-telemetry'
type HeldReason = Exclude<ResetContinueGate, 'sent' | 'ended'>

/** Sends per 10 s pass; 64 limited chats freed by one reset start over about 5 minutes. */
const USAGE_LIMIT_CONTINUE_SENDS_PER_PASS = 2
/** Restarts counted at once before the next stopped chat waits. Work Orca did not restart never
 *  counts: a host busier than this would hold a stopped chat for good. */
const USAGE_LIMIT_CONTINUE_MAX_RESTARTS = 12
/** One idle reading can fall between a turn's writes; a restart is done once it stays idle this long. */
const USAGE_LIMIT_RESTART_IDLE_MS = 5000
/** A restart waiting on a person or a background task never reads idle; it stops counting here. */
const USAGE_LIMIT_RESTART_HOLD_MS = 10 * 60_000

export type UsageLimitRestart = { at: number; idleSince?: number }

export type UsageLimitContinueSendCut = HostUsageLimitCut & {
  resetsAt: number
  turnEndedAt: number
}
/** `identity` names the journal's cut, not a reset a switch or room derived: a reading that comes
 *  and goes never clears an unconfirmed send. */
export type UsageLimitTrackedAttempt = UsageLimitContinueAttempt & { at: number; targeted?: true }

async function deferUnchangedCut(
  deps: UsageLimitContinueDeps,
  cold: UsageLimitColdCuts,
  attempts: Map<string, UsageLimitTrackedAttempt>,
  id: string,
  cut: UsageLimitContinueSendCut,
  at: number
): Promise<'unchanged' | 'missing' | 'replaced'> {
  const current = activeUsageLimitCut(deps.host.store.getRecord(id), await cold.read(id))
  // Admission also refuses temporary backlog; yield the next passes without spending a failure.
  const key = attemptIdentity(cut)
  if (current && attemptIdentity(current) === key) {
    attempts.set(id, { identity: key, count: attempts.get(id)?.count ?? 0, at })
    return 'unchanged'
  }
  attempts.delete(id)
  return current ? 'replaced' : 'missing'
}

export async function sendUsageLimitContinue(args: {
  deps: UsageLimitContinueDeps
  holds: UsageLimitAccountHolds
  cold: UsageLimitColdCuts
  attempts: Map<string, UsageLimitTrackedAttempt>
  eligible: (id: string, cut: HostUsageLimitCut) => cut is UsageLimitContinueSendCut
  id: string
  cut: UsageLimitContinueSendCut
  selected?: () => boolean
  switched?: boolean
  onAccepted?: () => void | ContinueStartReport
  onTerminalFailure?: (reason: 'superseded' | 'failed') => Promise<void> | void
  onResetGate?: (outcome: ResetContinueGate) => void
}): Promise<void> {
  const { deps, holds, cold, attempts, eligible, id, cut, onAccepted, onTerminalFailure } = args
  const reportGate = (outcome: ResetContinueGate): void => {
    try {
      args.onResetGate?.(outcome)
    } catch {}
  }
  // Earlier sends take time; moved sources resolve again, once per new witness for every chat.
  if (!holds.bindingHolds(id, deps.host, holds.attributionBinding(id))) {
    await holds.attribute(id, deps.host, cut, deps.now())
  }
  const deferOrEnd = async (at: number, outcome: HeldReason) => {
    const state = await deferUnchangedCut(deps, cold, attempts, id, cut, at)
    if (state === 'unchanged') {
      return reportGate(outcome)
    }
    if (state === 'replaced') {
      reportGate('ended')
    }
    await onTerminalFailure?.('superseded')
  }
  // Still moving: yield without spending an attempt; a later pass resolves on settled sources.
  const binding = holds.attributionBinding(id)
  if (binding?.runtimeFence === undefined || !holds.bindingHolds(id, deps.host, binding)) {
    return deferOrEnd(deps.now(), 'binding')
  }
  // The reading is live: one that arrived during earlier sends holds this one.
  const check = (c: UsageLimitContinueSendCut) =>
    args.selected
      ? args.selected() && holds.movedAndDue(id, c, deps.now())
        ? 'ready'
        : 'send_refused'
      : usageLimitContinueReadiness(deps.host.store, holds, attempts, id, c, deps.now())
  const r = check(cut)
  if (r !== 'ready') {
    reportGate(r)
    deps.publish(id)
    return
  }
  const at = deps.now()
  const { runtimeFence, launchFence } = binding
  const attempt: UsageLimitTrackedAttempt = {
    identity: attemptIdentity(cut),
    count: (attempts.get(id)?.count ?? 0) + 1,
    at
  }
  let supersededGate: HeldReason = 'send_refused'
  try {
    const record = holds.movesAccount(id, cut) ? deps.host.store.getRecord(id) : undefined
    const provider = record?.provider
    const supported = provider === 'claude' || provider === 'codex'
    const choice =
      record && supported ? deps.moveTarget?.({ record, provider, cut, binding }) : undefined
    const targetAccount = choice?.kind === 'move' ? new UsageLimitTarget(choice.target) : undefined
    if (choice?.kind === 'wait' || (targetAccount && !targetAccount.current())) {
      supersededGate = 'binding'
      throw new RestartContinuationSupersededError()
    }
    // Delivery retires the spent child before dispatch. Recheck after the asynchronous admission gates.
    const stopsBackgroundCommands = (current: HostUsageLimitCut) => {
      // Repeat the original message even when the first attempt already stopped the commands.
      if (current.retryUnsent) {
        return current.retryStoppedCommands === true
      }
      return (
        (current.retryStoppedCommands === true &&
          (!deps.hasLiveAgent?.(id) ||
            (current.fence !== undefined &&
              launchFence !== undefined &&
              launchFence > current.fence))) ||
        (supported &&
          atQuota(current) &&
          holds.movesAccount(id, current) &&
          deps.hasRunningCommands?.(id) === true)
      )
    }
    const stopsCommands = stopsBackgroundCommands(cut)
    const mutation = await usageLimitContinueMutation({
      stopsCommands,
      sessionId: id,
      cut: args.switched ? { ...cut, resetFromSwitch: true } : cut,
      at,
      expectedRuntimeFence: runtimeFence
    })
    const result = await deps.send({
      ...mutation,
      ...(targetAccount ? { targetAccount } : {}),
      expectedContinuationLaunch: { runtimeFence, launchFence },
      beforeRun: async () => {
        const read = await cold.read(id)
        const current = read && holds.withSwitchReset(id, read)
        const gate: HeldReason | 'ready' =
          !current || attemptIdentity(current) !== attemptIdentity(cut)
            ? 'send_refused'
            : !eligible(id, current) || deps.host.chatPaused?.(id)
              ? 'not_eligible'
              : (await holds.moveBlocked(id, current))
                ? 'queue_or_busy'
                : !holds.bindingHolds(id, deps.host, binding) ||
                    (targetAccount &&
                      (!holds.movesAccount(id, current) || !targetAccount.current()))
                  ? 'binding'
                  : check(current)
        if (gate !== 'ready' || !current || stopsCommands !== stopsBackgroundCommands(current)) {
          supersededGate = gate === 'ready' ? 'queue_or_busy' : gate
          throw new RestartContinuationSupersededError()
        }
      }
    })
    if (result.ok) {
      // The journal decides whether a rejected continuation reopens this cut.
      if (targetAccount) {
        attempts.set(id, { ...attempt, targeted: true })
      }
      reportGate('sent')
      const report = onAccepted?.()
      void deps.resumeStoppedGoal?.(id, mutation.envelope.clientOperationId, report || undefined)
      return
    }
    if (result.refusal.details?.reason === 'continuationSuperseded') {
      return await deferOrEnd(at, 'queue_or_busy')
    }
    reportGate('send_refused')
    attempts.set(id, attempt)
    if (attempt.count >= 5) {
      await onTerminalFailure?.('failed')
    }
  } catch (error) {
    if (error instanceof RestartContinuationSupersededError) {
      return deferOrEnd(at, supersededGate)
    }
    reportGate('send_refused')
    // An exception cannot prove the message was refused before acceptance; never send it twice.
    const nextAttempt =
      error instanceof AgentSessionPreDispatchError ? attempt : { ...attempt, unconfirmed: true }
    attempts.set(id, nextAttempt)
    deps.host.logger.warn('automatic continue could not be confirmed', {
      scope: 'usage-limit-continue',
      sessionId: id,
      error
    })
    if (nextAttempt.unconfirmed || nextAttempt.count >= 5) {
      await onTerminalFailure?.('failed')
    }
  }
  deps.publish(id)
}

export type UsageLimitDueEntry =
  | {
      kind: 'continue'
      id: string
      cut: UsageLimitContinueSendCut
      at: number
      send?: () => Promise<void>
    }
  | {
      kind: 'mail'
      id: string
      cut: { resetsAt: number }
      at: number
      wake: () => Promise<boolean>
    }

export function sendSwitchedUsageLimitContinue(args: {
  deps: UsageLimitSweepDeps
  holds: UsageLimitAccountHolds
  cold: UsageLimitColdCuts
  attempts: Map<string, UsageLimitTrackedAttempt>
  eligible: (id: string, cut: HostUsageLimitCut) => cut is UsageLimitContinueSendCut
  id: string
  cut: UsageLimitContinueSendCut & { resetFromSwitch?: true }
  onResetGate?: (outcome: ResetContinueGate) => void
}): Promise<void> {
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

/** Sends one sweep pass has made; the fallback move and the usual continue share it. */
export type UsageLimitLaunchBudget = { sent: number }

type LaunchDeps = Pick<UsageLimitContinueDeps, 'agentBusy' | 'hasLiveAgent' | 'now'>

/** Frees the restart slots of chats that finished or held theirs too long. */
export function pruneUsageLimitRestarts(
  deps: LaunchDeps,
  restarts: Map<string, UsageLimitRestart>,
  now: number
): void {
  for (const [id, restart] of restarts) {
    const idleSince = deps.agentBusy?.(id) ? undefined : (restart.idleSince ?? now)
    if (
      now - restart.at >= USAGE_LIMIT_RESTART_HOLD_MS ||
      (idleSince !== undefined && now - idleSince >= USAGE_LIMIT_RESTART_IDLE_MS)
    ) {
      restarts.delete(id)
    } else {
      restart.idleSince = idleSince
    }
  }
}

/** Takes one of this pass's sends and, for a chat with no live agent or one moving to another
 *  agent (`replacesAgent`), a restart slot; false leaves the chat for a later pass. */
export function takeUsageLimitLaunch(
  deps: LaunchDeps,
  restarts: Map<string, UsageLimitRestart>,
  budget: UsageLimitLaunchBudget,
  id: string,
  replacesAgent = false
): boolean {
  if (budget.sent >= USAGE_LIMIT_CONTINUE_SENDS_PER_PASS) {
    return false
  }
  if (deps.agentBusy && (replacesAgent || !deps.hasLiveAgent?.(id)) && !restarts.has(id)) {
    if (restarts.size >= USAGE_LIMIT_CONTINUE_MAX_RESTARTS) {
      return false
    }
    // Taken before the send: acceptance can precede delivery.
    restarts.set(id, { at: deps.now() })
  }
  budget.sent += 1
  return true
}

/** Takes a launch as takeUsageLimitLaunch does; the release gives back the send and any restart
 *  slot it took, for a send that did not act. Null when no launch is free. */
export function reserveUsageLimitLaunch(
  ...args: Parameters<typeof takeUsageLimitLaunch>
): (() => void) | null {
  const [, restarts, budget, id] = args
  const hadRestart = restarts.has(id)
  if (!takeUsageLimitLaunch(...args)) {
    return null
  }
  return () => {
    budget.sent -= 1
    if (!hadRestart) {
      restarts.delete(id)
    }
  }
}

/** Sends the oldest due continues and mail wakes, a few per pass. A chat with no live agent takes
 *  one of the restart slots and keeps it until it has finished or held it too long. */
export async function sendDueUsageLimitContinues<
  T extends { id: string; at: number; cut: { resetsAt: number } }
>(args: {
  due: T[]
  deps: LaunchDeps & Pick<UsageLimitContinueDeps, 'distroAsleep'>
  restarts: Map<string, UsageLimitRestart>
  send: (id: string, cut: T['cut'], entry: T) => Promise<boolean | void>
  onDeferred?: (entry: T, reason: 'queue_or_busy') => void
  budget?: UsageLimitLaunchBudget
}): Promise<void> {
  const { due, deps, restarts, send, onDeferred } = args
  const budget = args.budget ?? { sent: 0 }
  due.sort((a, b) => a.at - b.at || a.cut.resetsAt - b.cut.resetsAt)
  pruneUsageLimitRestarts(deps, restarts, deps.now())
  for (const next of due) {
    if (
      budget.sent >= USAGE_LIMIT_CONTINUE_SENDS_PER_PASS ||
      // Before the send and its restart slot: a later pass asks again, and no attempt is spent.
      (await deps.distroAsleep?.(next.id))
    ) {
      onDeferred?.(next, 'queue_or_busy')
      continue
    }
    // A send that did not act gives back its send and the restart slot it took.
    const release = reserveUsageLimitLaunch(deps, restarts, budget, next.id)
    if (!release) {
      onDeferred?.(next, 'queue_or_busy')
      continue
    }
    try {
      if ((await send(next.id, next.cut, next)) === false) {
        release()
      }
    } catch (error) {
      release()
      throw error
    }
  }
}
