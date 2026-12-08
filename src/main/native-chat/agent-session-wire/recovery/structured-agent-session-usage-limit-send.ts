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
import type { UsageLimitContinueAttempt } from './structured-agent-session-usage-limit-disposition'

export type UsageLimitContinueSendCut = HostUsageLimitCut & {
  resetsAt: number
  turnEndedAt: number
}
/** `identity` names the journal's cut, not a reset a switch or room derived: a reading that comes
 *  and goes never clears an unconfirmed send. */
export type UsageLimitTrackedAttempt = UsageLimitContinueAttempt & { at: number }

async function deferUnchangedCut(
  cold: UsageLimitColdCuts,
  attempts: Map<string, UsageLimitTrackedAttempt>,
  id: string,
  cut: UsageLimitContinueSendCut,
  at: number
): Promise<void> {
  const current = await cold.read(id)
  // Admission also refuses temporary backlog; yield the next passes without spending a failure.
  const key = attemptIdentity(cut)
  if (current && attemptIdentity(current) === key) {
    attempts.set(id, { identity: key, count: attempts.get(id)?.count ?? 0, at })
  } else {
    attempts.delete(id)
  }
}

/** Sends the continue; resolves the resumed turn's fence when the resume is in flight (the send was
 *  accepted, so the agent will begin its next turn at that fence), 'unconfirmed' when the send threw
 *  after it may have been accepted (it keeps a resume slot until its hold passes or its journal
 *  closes), undefined when it was superseded or refused and so must not keep a resume slot. */
export async function sendUsageLimitContinue(args: {
  deps: UsageLimitContinueDeps
  holds: UsageLimitAccountHolds
  cold: UsageLimitColdCuts
  attempts: Map<string, UsageLimitTrackedAttempt>
  eligible: (id: string, cut: HostUsageLimitCut) => cut is UsageLimitContinueSendCut
  id: string
  cut: UsageLimitContinueSendCut
}): Promise<number | 'unconfirmed' | undefined> {
  const { deps, holds, cold, attempts, eligible, id, cut } = args
  // Earlier sends take time; moved sources resolve again, once per new witness for every chat.
  if (!holds.bindingHolds(id, deps.host, holds.attributionBinding(id))) {
    await holds.attribute(id, deps.host, cut, deps.now())
  }
  // Still moving: yield without spending an attempt; a later pass resolves on settled sources.
  const binding = holds.attributionBinding(id)
  if (binding?.runtimeFence === undefined || !holds.bindingHolds(id, deps.host, binding)) {
    await deferUnchangedCut(cold, attempts, id, cut, deps.now())
    return undefined
  }
  // The reading is live: one that arrived during earlier sends holds this one.
  if (!holds.ready(id, cut, deps.now())) {
    deps.publish(id)
    return undefined
  }
  const at = deps.now()
  const { runtimeFence, launchFence } = binding
  const attempt: UsageLimitTrackedAttempt = {
    identity: attemptIdentity(cut),
    count: (attempts.get(id)?.count ?? 0) + 1,
    at
  }
  try {
    const result = await deps.send({
      ...(await usageLimitContinueMutation({
        sessionId: id,
        cut,
        at,
        expectedRuntimeFence: runtimeFence
      })),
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
        // Memory can turn critical during the awaits above, past admission's check.
        if (deps.memoryLevel?.() === 'critical') {
          deps.host.logger.warn('usage-limit deferred', {
            scope: 'usage-limit-continue',
            sessionId: id,
            reason: 'memory-pressure'
          })
          throw new RestartContinuationSupersededError()
        }
      }
    })
    if (result.ok) {
      return result.fence
    }
    if (result.refusal.details?.reason === 'continuationSuperseded') {
      await deferUnchangedCut(cold, attempts, id, cut, at)
      return undefined
    }
    attempts.set(id, attempt)
  } catch (error) {
    if (error instanceof RestartContinuationSupersededError) {
      await deferUnchangedCut(cold, attempts, id, cut, at)
      return undefined
    }
    // An exception cannot prove the message was refused before acceptance; never send it twice.
    const refused = error instanceof AgentSessionPreDispatchError
    attempts.set(id, refused ? attempt : { ...attempt, unconfirmed: true })
    deps.host.logger.warn('automatic continue could not be confirmed', {
      scope: 'usage-limit-continue',
      sessionId: id,
      error
    })
    deps.publish(id)
    // The resume may have been accepted: it keeps a slot until its hold passes or its journal closes.
    return refused ? undefined : 'unconfirmed'
  }
  deps.publish(id)
  return undefined
}
