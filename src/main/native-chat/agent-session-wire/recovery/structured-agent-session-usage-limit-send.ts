import { UsageLimitTarget } from './structured-agent-session-usage-limit-target'
import {
  cutRefForMovedCheck,
  followMove
} from './structured-agent-session-usage-limit-account-cache'
import type { UsageLimitSweepDeps } from './structured-agent-session-host-background'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import { AgentSessionPreDispatchError } from '../operations/structured-agent-session-operation-settlement'
import {
  attemptIdentity,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import { RestartContinuationSupersededError } from './structured-agent-session-restart-continuation'
import type { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import type { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import { usageLimitContinueMutation } from './structured-agent-session-usage-limit-continue-message'
import {
  cancelsCut,
  activeUsageLimitCut,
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

export type UsageLimitStart = { at: number; launchFence?: number; cut: UsageLimitContinueSendCut }

// Acceptance precedes launch. Keep the selection until the new child records its account.
export function providersStarting(
  {
    deps,
    starts,
    scopedIds,
    holds
  }: {
    deps: UsageLimitContinueDeps
    starts: Map<string, UsageLimitStart>
    scopedIds?: ReadonlySet<string>
    holds: UsageLimitAccountHolds
  },
  due: UsageLimitDueEntry[]
): Set<string> {
  const now = deps.now()
  const ready = new Set<string>()
  for (const entry of due) {
    if (entry.kind !== 'continue' || !holds.movesAccount(entry.id, entry.cut)) {
      continue
    }
    const { id, cut } = entry
    const record = deps.host.store.getRecord(id)
    if (record?.provider === 'claude' || record?.provider === 'codex') {
      ready.add(id)
      if (starts.get(id)?.cut.turnItemId !== cut.turnItemId) {
        starts.set(id, { at: now, launchFence: record.launchedAccount?.fence, cut })
      }
    }
  }
  const providers = new Set<string>()
  for (const [id, start] of starts) {
    const record = deps.host.store.getRecord(id)
    const waiting = ready.has(id) || (scopedIds && !scopedIds.has(id)) || deps.agentBusy?.(id)
    if (
      !record ||
      !waiting ||
      record.launchedAccount?.fence !== start.launchFence ||
      cancelsCut(record.usageLimitContinueCancel, start.cut)
    ) {
      starts.delete(id)
    } else if (now - start.at < USAGE_LIMIT_RESTART_HOLD_MS) {
      providers.add(record.provider)
    }
  }
  return providers
}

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
  onStarting?: () => Promise<void>
  onAccepted?: () => void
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
      : holds.readiness(id, c, deps.now())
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
    const record =
      deps.moveTarget && holds.movesAccount(id, cut) ? deps.host.store.getRecord(id) : undefined
    const choice =
      record && (record.provider === 'claude' || record.provider === 'codex')
        ? deps.moveTarget?.({ record, provider: record.provider, cut, binding })
        : undefined
    const targetAccount = choice?.kind === 'move' ? new UsageLimitTarget(choice.target) : undefined
    if (choice?.kind === 'wait' || (targetAccount && !targetAccount.current())) {
      supersededGate = 'binding'
      throw new RestartContinuationSupersededError()
    }
    const mutation = await usageLimitContinueMutation({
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
            : !eligible(id, current)
              ? 'not_eligible'
              : (await holds.moveBlocked(id, current))
                ? 'queue_or_busy'
                : !holds.bindingHolds(id, deps.host, binding) ||
                    (targetAccount &&
                      (!holds.movesAccount(id, current) || !targetAccount.current()))
                  ? 'binding'
                  : check(current)
        if (gate !== 'ready') {
          supersededGate = gate
          throw new RestartContinuationSupersededError()
        }
        await args.onStarting?.()
      }
    })
    if (result.ok) {
      // Only a proven stale refusal can reopen this cut after acceptance.
      if (targetAccount) {
        attempts.set(id, { ...attempt, targeted: true })
      }
      reportGate('sent')
      onAccepted?.()
      void deps.resumeStoppedGoal?.(id, mutation.envelope.clientOperationId)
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
    onStarting: async () => deps.accountSwitch?.noteMoved(id, switchCut),
    onAccepted: () => deps.accountSwitch?.confirmContinued(id, switchCut),
    onTerminalFailure: (r) => deps.accountSwitch?.failSwitched(id, switchCut, r)
  })
}

/** Sends the oldest due continues and mail wakes, a few per pass. A chat with no live agent takes
 *  one of the restart slots and keeps it until it has finished or held it too long. */
export async function sendDueUsageLimitContinues<
  T extends { id: string; at: number; cut: { resetsAt: number } }
>(args: {
  due: T[]
  deps: Pick<UsageLimitContinueDeps, 'agentBusy' | 'hasLiveAgent' | 'distroAsleep' | 'now'>
  restarts: Map<string, UsageLimitRestart>
  send: (id: string, cut: T['cut'], entry: T) => Promise<boolean | void>
  onDeferred?: (entry: T, reason: 'queue_or_busy') => void
}): Promise<void> {
  const { due, deps, restarts, send, onDeferred } = args
  due.sort((a, b) => a.at - b.at || a.cut.resetsAt - b.cut.resetsAt)
  const now = deps.now()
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
  let sent = 0
  for (const next of due) {
    if (sent >= USAGE_LIMIT_CONTINUE_SENDS_PER_PASS) {
      onDeferred?.(next, 'queue_or_busy')
      continue
    }
    // Before the send and its restart slot: a later pass asks again, and no attempt is spent.
    if (await deps.distroAsleep?.(next.id)) {
      onDeferred?.(next, 'queue_or_busy')
      continue
    }
    let reservedRestart = false
    if (deps.agentBusy && !deps.hasLiveAgent?.(next.id) && !restarts.has(next.id)) {
      if (restarts.size >= USAGE_LIMIT_CONTINUE_MAX_RESTARTS) {
        onDeferred?.(next, 'queue_or_busy')
        continue
      }
      // Taken before the send: acceptance can precede delivery.
      restarts.set(next.id, { at: now })
      reservedRestart = true
    }
    try {
      const acted = (await send(next.id, next.cut, next)) !== false
      if (acted) {
        sent += 1
      } else if (reservedRestart) {
        restarts.delete(next.id)
      }
    } catch (error) {
      if (reservedRestart) {
        restarts.delete(next.id)
      }
      throw error
    }
  }
}
