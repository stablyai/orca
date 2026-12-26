import { createHash } from 'node:crypto'
import { structuredAgentSessionPayloadFingerprint } from '../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import type { AgentSessionThreadGoalChange } from '../../../../shared/agent-session/thread-goals/agent-session-thread-goal-wire'
import { isChatDistroAsleep } from '../../../runtime/agent-session/records/agent-session-passive-read-folder'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'
import { refuseThreadGoalUnsupported } from '../operations/structured-agent-session-thread-goal'
import { refuseUnsupportedTargetPick } from '../operations/structured-agent-session-target-selection'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'

type GoalHost = Pick<
  StructuredAgentSessionHost,
  'send' | 'deps' | 'conversation' | 'observeConversationPublications'
> & { mutations: Pick<StructuredAgentSessionHost['mutations'], 'changeThreadGoal'> }
type JournalReads = Awaited<ReturnType<StructuredAgentSessionHost['journalReads']>>

const CONTINUE_TURN_WAIT_MS = 30_000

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
  context: Pick<StructuredAgentSessionMutationContext, 'deps' | 'sessions' | 'now'>
): Pick<
  UsageLimitContinueDeps,
  'send' | 'resumeStoppedGoal' | 'readUnresponsiveCut' | 'canSwitchTo' | 'distroAsleep'
> {
  const { store, resolveWorkspacePath, logger } = context.deps
  return {
    distroAsleep: async (id) => {
      try {
        const record = store.getRecord(id)
        return record !== null && (await isChatDistroAsleep(record, resolveWorkspacePath))
      } catch (error) {
        // Unknown holds this chat only; the other due chats still go out.
        logger.warn('checking the distro of a usage-limited chat failed', {
          scope: 'usage-limit-continue',
          sessionId: id,
          error
        })
        return true
      }
    },
    send: (params) => host.send(CALLER, params),
    readUnresponsiveCut: async (id, target) =>
      (await context.sessions.get(id)?.journal.reads.unresponsiveCut(target)) ?? null,
    canSwitchTo: (record, agent) =>
      refuseUnsupportedTargetPick(context.deps, record, agent) === null,
    resumeStoppedGoal: (id, continueId) =>
      resumeUsageLimitedThreadGoal(host, id, continueId, context.now()).catch((error: unknown) =>
        host.deps.logger.warn('resuming the usage-limited goal failed', {
          scope: 'usage-limit-continue',
          sessionId: id,
          error
        })
      )
  }
}

/** Whether the continue's turn starts running within 30 s; false once the continue is refused. As
 *  the reference does, the goal activates on the started turn, whose row trails the send's acceptance. */
function continueTurnRuns(
  host: GoalHost,
  sessionId: string,
  continueId: string,
  reads: JournalReads
): Promise<boolean> {
  return new Promise((resolve) => {
    let release = (): void => {}
    let settled = false
    let checking = false
    let recheck = false
    const finish = (runs: boolean): void => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        release()
        resolve(runs)
      }
    }
    const timer = setTimeout(() => finish(false), CONTINUE_TURN_WAIT_MS)
    timer.unref?.()
    // One read pair at a time; commits landing meanwhile fold into one more check.
    const check = async (): Promise<void> => {
      if (checking) {
        recheck = true
        return
      }
      checking = true
      try {
        do {
          recheck = false
          const state = (await reads.submission(continueId))?.dispatchState
          if (state !== 'pending' && state !== 'accepted') {
            return finish(false)
          }
          if (state === 'accepted' && (await reads.runningTurn({ root: true })) !== null) {
            return finish(true)
          }
        } while (recheck && !settled)
      } catch {
        finish(false)
      } finally {
        checking = false
      }
    }
    release = host.observeConversationPublications(sessionId, {
      next: () => void check(),
      error: () => finish(false)
    })
    if (settled) {
      release()
    }
  })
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
  if (
    (await reads.threadGoalSource()).goal?.status !== 'usageLimited' ||
    !(await continueTurnRuns(host, sessionId, continueId, reads))
  ) {
    return
  }
  // Entropy names the continue, so each accepted continue owns one goal operation.
  const entropy = createHash('sha256').update(`${sessionId}\0${continueId}`).digest('hex')
  const result = await host.mutations.changeThreadGoal(CALLER, {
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
