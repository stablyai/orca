import type { UsageLimitSweepDeps } from './structured-agent-session-host-background'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import { AgentSessionPreDispatchError } from '../operations/structured-agent-session-operation-settlement'
import {
  switchFreeIdentity as attemptIdentity,
  type SwitchReset,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import { sameQuotaLineage } from './structured-agent-session-switch-eligibility'
import { RestartContinuationSupersededError } from './structured-agent-session-restart-continuation'
import type { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import type { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import { usageLimitContinueMutation } from './structured-agent-session-usage-limit-continue-message'
import {
  activeUsageLimitCut,
  type UsageLimitContinueAttempt
} from './structured-agent-session-usage-limit-disposition'

/** Sends per 10 s pass; 64 limited chats freed by one reset start over about 5 minutes. */
const USAGE_LIMIT_CONTINUE_SENDS_PER_PASS = 2
/** Pause cold auto-continue launches once this many provider children are starting or running a turn on this host. */
export const USAGE_LIMIT_CONTINUE_MAX_LIVE_AGENTS = 12

export type UsageLimitContinueSendCut = HostUsageLimitCut &
  SwitchReset & {
    resetsAt: number
    turnEndedAt: number
  }
/** `identity` names the journal's cut, not a reset a switch or room derived: a reading that comes
 *  and goes never clears an unconfirmed send. */
export type UsageLimitTrackedAttempt = UsageLimitContinueAttempt & { at: number }

async function deferUnchangedCut(
  deps: UsageLimitContinueDeps,
  cold: UsageLimitColdCuts,
  attempts: Map<string, UsageLimitTrackedAttempt>,
  id: string,
  cut: UsageLimitContinueSendCut,
  at: number
): Promise<boolean> {
  const current = activeUsageLimitCut(deps.host.store.getRecord(id), await cold.read(id))
  // Admission also refuses temporary backlog; yield the next passes without spending a failure.
  const key = attemptIdentity(cut)
  if (current && attemptIdentity(current) === key) {
    attempts.set(id, { identity: key, count: attempts.get(id)?.count ?? 0, at })
    return true
  }
  attempts.delete(id)
  return false
}

export async function sendUsageLimitContinue(args: {
  deps: UsageLimitSweepDeps
  holds: UsageLimitAccountHolds
  cold: UsageLimitColdCuts
  attempts: Map<string, UsageLimitTrackedAttempt>
  eligible: (id: string, cut: HostUsageLimitCut) => cut is UsageLimitContinueSendCut
  id: string
  cut: UsageLimitContinueSendCut
  onAccepted?: () => void
  onTerminalFailure?: (reason: 'superseded' | 'failed') => Promise<void> | void
}): Promise<void> {
  const { deps, holds, cold, attempts, eligible, id, cut, onAccepted, onTerminalFailure } = args
  // Earlier sends take time; moved sources resolve again, once per new witness for every chat.
  if (!holds.bindingHolds(id, deps.host, holds.attributionBinding(id))) {
    await holds.attribute(id, deps.host, cut, deps.now())
  }
  // Still moving: yield without spending an attempt; a later pass resolves on settled sources.
  const binding = holds.attributionBinding(id)
  if (binding?.runtimeFence === undefined || !holds.bindingHolds(id, deps.host, binding)) {
    if (!(await deferUnchangedCut(deps, cold, attempts, id, cut, deps.now()))) {
      await onTerminalFailure?.('superseded')
    }
    return
  }
  if (
    deps.accountSwitch &&
    holds.movedForCut(id, cut) &&
    !deps.accountSwitch.history.admit(id, cut)
  ) {
    return
  }
  const selectionUsable = () => {
    const record = deps.host.store.getRecord(id)
    if (cut.quota) {
      return (
        !!record && !!deps.host.usageLimitAutoContinue?.usableStartAccount?.(record, deps.now())
      )
    }
    return (
      !holds.hasUsableSelection(id, cut) ||
      (record &&
        deps.host.usageLimitAutoContinue?.usableStartAccount?.(record, deps.now()) !== null)
    )
  }
  // The reading is live: one that arrived during earlier sends holds this one.
  if (!selectionUsable() || !holds.ready(id, cut, deps.now())) {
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
  try {
    const mutation = await usageLimitContinueMutation({
      sessionId: id,
      cut,
      at,
      expectedRuntimeFence: runtimeFence
    })
    const result = await deps.send({
      ...mutation,
      expectedContinuationLaunch: { runtimeFence, launchFence },
      beforeRun: async () => {
        const read = await cold.read(id)
        const current = read && holds.withSwitchReset(id, read)
        if (
          !current ||
          !sameQuotaLineage(current, cut) ||
          attemptIdentity(current) !== attemptIdentity(cut) ||
          !eligible(id, current) ||
          (await holds.moveBlocked(id, current)) ||
          (holds.movedForCut(id, current) &&
            deps.accountSwitch &&
            !deps.accountSwitch.history.admit(id, current)) ||
          !holds.bindingHolds(id, deps.host, binding) ||
          !selectionUsable() ||
          !holds.ready(id, current, deps.now())
        ) {
          throw new RestartContinuationSupersededError()
        }
      }
    })
    if (result.ok) {
      onAccepted?.()
      void deps.resumeStoppedGoal?.(id, mutation.envelope.clientOperationId)
      return
    }
    if (result.refusal.details?.reason === 'continuationSuperseded') {
      if (!(await deferUnchangedCut(deps, cold, attempts, id, cut, at))) {
        await onTerminalFailure?.('superseded')
      }
      return
    }
    attempts.set(id, attempt)
    if (attempt.count >= 5) {
      await onTerminalFailure?.('failed')
    }
  } catch (error) {
    if (error instanceof RestartContinuationSupersededError) {
      if (!(await deferUnchangedCut(deps, cold, attempts, id, cut, at))) {
        await onTerminalFailure?.('superseded')
      }
      return
    }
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

/** Sends the oldest due continues, a few per pass; a chat with no live agent waits while the host is at its cap. */
export async function sendDueUsageLimitContinues(args: {
  due: { id: string; cut: UsageLimitContinueSendCut; at: number }[]
  deps: Pick<UsageLimitContinueDeps, 'liveAgentCount' | 'hasLiveAgent'>
  inFlightSends?: Set<string>
  send: (id: string, cut: UsageLimitContinueSendCut) => Promise<void>
}): Promise<void> {
  const { due, deps, inFlightSends, send } = args
  due.sort((a, b) => a.at - b.at || a.cut.resetsAt - b.cut.resetsAt)
  const admitted: { id: string; cut: UsageLimitContinueSendCut }[] = []
  let coldSlots = USAGE_LIMIT_CONTINUE_MAX_LIVE_AGENTS
  for (const next of due) {
    if (
      (inFlightSends ? inFlightSends.size : admitted.length) >= USAGE_LIMIT_CONTINUE_SENDS_PER_PASS
    ) {
      break
    }
    if (inFlightSends?.has(next.id)) {
      continue
    }
    if (deps.liveAgentCount && !deps.hasLiveAgent?.(next.id)) {
      // Acceptance can precede delivery. Never spend the same free slot twice in one pass.
      if (coldSlots > 0) {
        coldSlots = Math.min(
          coldSlots,
          USAGE_LIMIT_CONTINUE_MAX_LIVE_AGENTS - deps.liveAgentCount()
        )
      }
      if (coldSlots <= 0) {
        continue
      }
      coldSlots -= 1
    }
    inFlightSends?.add(next.id)
    admitted.push(next)
  }
  await Promise.all(
    admitted.map((next) =>
      send(next.id, next.cut).finally(() => {
        inFlightSends?.delete(next.id)
      })
    )
  )
}

export function sendSwitchedUsageLimitContinue(args: {
  deps: UsageLimitSweepDeps
  holds: UsageLimitAccountHolds
  cold: UsageLimitColdCuts
  attempts: Map<string, UsageLimitTrackedAttempt>
  eligible: (id: string, cut: HostUsageLimitCut) => cut is UsageLimitContinueSendCut
  id: string
  cut: UsageLimitContinueSendCut
  onContinued?: (id: string) => void
}): Promise<void> {
  const { deps, holds, id, cut, onContinued } = args
  const switchCut = cut.resetFromSwitch ? { turnItemId: cut.turnItemId } : cut
  return sendUsageLimitContinue({
    ...args,
    onAccepted: () => {
      deps.accountSwitch?.confirmContinued(id, switchCut)
      holds.clearManualWake(id)
      onContinued?.(id)
    },
    onTerminalFailure: (r) => deps.accountSwitch?.failSwitched(id, switchCut, r)
  })
}
