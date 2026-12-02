import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import { AgentSessionPreDispatchError } from '../operations/structured-agent-session-operation-settlement'
import {
  readSavedUsageLimitCut,
  switchFreeIdentity as attemptIdentity,
  type HostUsageLimitCut,
  type SwitchReset
} from './structured-agent-session-usage-limit-chain'
import { usageLimitStopWithdrawal } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'
import { RestartContinuationSupersededError } from './structured-agent-session-restart-continuation'
import type { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import type { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import { usageLimitContinueMutation } from './structured-agent-session-usage-limit-continue-message'
import type { UsageLimitContinueAttempt } from './structured-agent-session-usage-limit-disposition'

export type UsageLimitContinueSendCut = HostUsageLimitCut &
  SwitchReset & {
    resetsAt: number
    turnEndedAt: number
  }
/** `identity` names the journal's cut, not a reset a switch or room derived: a reading that comes
 *  and goes never clears an unconfirmed send. */
export type UsageLimitTrackedAttempt = UsageLimitContinueAttempt & { at: number }

/** Keep the withdrawal in the chat because the release receipt can be pruned before reset. */
export async function withdrawStoppedChatQuotaRetry(
  host: StructuredAgentSessionHost,
  sessionId: string
): Promise<void> {
  const cut = usageLimitStopWithdrawal(
    await readSavedUsageLimitCut(host.deps.journalDatabase, sessionId)
  )
  if (cut) {
    await host.deps.store.cancelUsageLimitContinue(sessionId, cut)
  }
}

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

export async function sendUsageLimitContinue(args: {
  deps: UsageLimitContinueDeps
  holds: UsageLimitAccountHolds
  cold: UsageLimitColdCuts
  attempts: Map<string, UsageLimitTrackedAttempt>
  eligible: (id: string, cut: HostUsageLimitCut) => cut is UsageLimitContinueSendCut
  id: string
  cut: UsageLimitContinueSendCut
}): Promise<void> {
  const { deps, holds, cold, attempts, eligible, id, cut } = args
  // Earlier sends take time; moved sources resolve again, once per new witness for every chat.
  if (!holds.bindingHolds(id, deps.host, holds.attributionBinding(id))) {
    await holds.attribute(id, deps.host, cut, deps.now())
  }
  // Still moving: yield without spending an attempt; a later pass resolves on settled sources.
  const binding = holds.attributionBinding(id)
  if (binding?.runtimeFence === undefined || !holds.bindingHolds(id, deps.host, binding)) {
    await deferUnchangedCut(cold, attempts, id, cut, deps.now())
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
    const result = await deps.send({
      ...(await usageLimitContinueMutation({
        sessionId: id,
        cut,
        at,
        expectedRuntimeFence: runtimeFence
      })),
      expectedContinuationLaunch: { runtimeFence, launchFence },
      beforeRun: async () => {
        const current = await cold.read(id)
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
        if (
          deps.host.store.getRecord(id)?.sleptAt === undefined &&
          deps.host.usageLimitAutoContinue?.releasedAfterCut?.(id, current.turnEndedAt)
        ) {
          await deps.host.store.cancelUsageLimitContinue(id, {
            turnItemId: current.turnItemId,
            resetsAt: current.resetFromSwitch ? 0 : current.resetsAt
          })
          deps.publish(id)
          throw new RestartContinuationSupersededError()
        }
      }
    })
    if (result.ok) {
      return
    }
    if (result.refusal.details?.reason === 'continuationSuperseded') {
      await deferUnchangedCut(cold, attempts, id, cut, at)
      return
    }
    attempts.set(id, attempt)
  } catch (error) {
    if (error instanceof RestartContinuationSupersededError) {
      await deferUnchangedCut(cold, attempts, id, cut, at)
      return
    }
    // An exception cannot prove the message was refused before acceptance; never send it twice.
    attempts.set(
      id,
      error instanceof AgentSessionPreDispatchError ? attempt : { ...attempt, unconfirmed: true }
    )
    deps.host.logger.warn('automatic continue could not be confirmed', {
      scope: 'usage-limit-continue',
      sessionId: id,
      error
    })
  }
  deps.publish(id)
}
