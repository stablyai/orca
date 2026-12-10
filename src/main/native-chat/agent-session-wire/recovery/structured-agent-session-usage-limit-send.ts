import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import { AgentSessionPreDispatchError } from '../operations/structured-agent-session-operation-settlement'
import {
  switchFreeIdentity as attemptIdentity,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import { RestartContinuationSupersededError } from './structured-agent-session-restart-continuation'
import type { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import type { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import { usageLimitContinueMutation } from './structured-agent-session-usage-limit-continue-message'
import {
  activeUsageLimitCut,
  type UsageLimitContinueAttempt
} from './structured-agent-session-usage-limit-disposition'

/** Sends per 10 s pass; 64 limited chats freed by one reset start over about 5 minutes. */
export const USAGE_LIMIT_CONTINUE_SENDS_PER_PASS = 2
/** Pause cold auto-continue launches once this many provider children are already live on this host. */
export const USAGE_LIMIT_CONTINUE_MAX_LIVE_AGENTS = 12

export type UsageLimitContinueSendCut = HostUsageLimitCut & {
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
  deps: UsageLimitContinueDeps
  holds: UsageLimitAccountHolds
  cold: UsageLimitColdCuts
  attempts: Map<string, UsageLimitTrackedAttempt>
  eligible: (id: string, cut: HostUsageLimitCut) => cut is UsageLimitContinueSendCut
  id: string
  cut: UsageLimitContinueSendCut
  onAccepted?: () => void
  onTerminalFailure?: () => Promise<void> | void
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
      await onTerminalFailure?.()
    }
    return
  }
  // The reading is live: one that arrived during earlier sends holds this one.
  if (!holds.ready(id, cut, deps.now())) {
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
          attemptIdentity(current) !== attemptIdentity(cut) ||
          !eligible(id, current) ||
          (await holds.moveBlocked(id, current)) ||
          !holds.bindingHolds(id, deps.host, binding) ||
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
        await onTerminalFailure?.()
      }
      return
    }
    attempts.set(id, attempt)
    if (attempt.count >= 5) {
      await onTerminalFailure?.()
    }
  } catch (error) {
    if (error instanceof RestartContinuationSupersededError) {
      if (!(await deferUnchangedCut(deps, cold, attempts, id, cut, at))) {
        await onTerminalFailure?.()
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
      await onTerminalFailure?.()
    }
  }
  deps.publish(id)
}

/** Sends up to USAGE_LIMIT_CONTINUE_SENDS_PER_PASS due continuations while respecting the live-agent cap. */
export async function sendDueUsageLimitContinues(args: {
  due: { id: string; cut: UsageLimitContinueSendCut; at: number }[]
  deps: UsageLimitContinueDeps
  holds: UsageLimitAccountHolds
  cold: UsageLimitColdCuts
  attempts: Map<string, UsageLimitTrackedAttempt>
  eligible: (id: string, cut: HostUsageLimitCut) => cut is UsageLimitContinueSendCut
  sendsPerPass?: number
  send?: (id: string, cut: UsageLimitContinueSendCut) => Promise<void>
}): Promise<void> {
  const { due, deps, sendsPerPass = USAGE_LIMIT_CONTINUE_SENDS_PER_PASS, send } = args
  due.sort((a, b) => a.at - b.at || a.cut.resetsAt - b.cut.resetsAt)
  // One at a time, since a cold send can start an agent process; the rest stay due for later
  // passes, so a reset that frees many chats does not start their agents all at once.
  const maxLiveAgents = deps.maxLiveAgents ?? USAGE_LIMIT_CONTINUE_MAX_LIVE_AGENTS
  let sent = 0
  for (const next of due) {
    if (sent >= sendsPerPass) {
      break
    }
    const alreadyLive = deps.hasLiveAgent?.(next.id) === true
    if (!alreadyLive && deps.liveAgentCount && deps.liveAgentCount() >= maxLiveAgents) {
      continue
    }
    await (send
      ? send(next.id, next.cut)
      : sendUsageLimitContinue({ ...args, id: next.id, cut: next.cut }))
    sent += 1
  }
}
