import { createHash } from 'node:crypto'
import { structuredAgentSessionPayloadFingerprint } from '../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import type { AgentSessionThreadGoalChange } from '../../../../shared/agent-session/thread-goals/agent-session-thread-goal-wire'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'
import { refuseThreadGoalUnsupported } from '../operations/structured-agent-session-thread-goal'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'

type GoalHost = Pick<
  StructuredAgentSessionHost,
  'send' | 'deps' | 'conversation' | 'changeThreadGoal'
>

const CALLER = { callerKey: 'trusted-local:usage-limit-continue' }
// Codex re-reads the goal in the change's lane, so a pause that landed first is kept.
const ACTIVE: AgentSessionThreadGoalChange = {
  kind: 'status',
  status: 'active',
  onlyFrom: 'usageLimited'
}

/** The automatic continue's calls into the host, made as Orca's own usage-limit caller. */
export function usageLimitContinueHostCalls(
  host: GoalHost,
  now: () => number
): Pick<UsageLimitContinueDeps, 'send' | 'resumeStoppedGoal'> {
  return {
    send: (params) => host.send(CALLER, params),
    resumeStoppedGoal: (id, continueId) =>
      resumeUsageLimitedThreadGoal(host, id, continueId, now()).catch((error: unknown) =>
        host.deps.logger.warn('resuming the usage-limited goal failed', {
          scope: 'usage-limit-continue',
          sessionId: id,
          error
        })
      )
  }
}

/** After an accepted automatic continue, restarts the goal the usage limit stopped, as Codex's own
 *  `/goal resume` does; a goal the user paused, or that blocked or finished, is left alone. */
async function resumeUsageLimitedThreadGoal(
  host: GoalHost,
  sessionId: string,
  continueId: string,
  now: number
): Promise<void> {
  const { store, adapter, agents, logger } = host.deps
  const record = store.getRecord(sessionId)
  if (!record || refuseThreadGoalUnsupported(adapter, agents, record.provider)) {
    return
  }
  const { reads } = (await host.conversation(sessionId)).journal
  if ((await reads.threadGoalSource()).goal?.status !== 'usageLimited') {
    return
  }
  // A continue the user stopped meanwhile leaves no run to join; the goal would restart work.
  const sent = (await reads.submission(continueId))?.dispatchState
  const continuing =
    sent === 'pending' ||
    (sent === 'accepted' && (await reads.runningTurn({ root: true })) !== null)
  if (!continuing) {
    return
  }
  // Entropy names the continue, so each accepted continue owns one goal operation.
  const entropy = createHash('sha256').update(`${sessionId}\0${continueId}`).digest('hex')
  const result = await host.changeThreadGoal(CALLER, {
    envelope: {
      sessionId,
      clientOperationId: `${Math.trunc(now)}-${entropy.slice(0, 32)}`,
      expectedRuntimeFence: record.lease.runtimeFence,
      payloadFingerprint: structuredAgentSessionPayloadFingerprint({
        method: 'agentSession.threadGoal',
        sessionId,
        fields: { change: ACTIVE }
      })
    },
    change: ACTIVE
  })
  if (!result.ok) {
    logger.warn('resuming the usage-limited goal failed', {
      scope: 'usage-limit-continue',
      sessionId,
      refusal: result.refusal
    })
  }
}
