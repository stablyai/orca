import { createHash } from 'node:crypto'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { structuredAgentSessionPayloadFingerprint } from '../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import type { AgentSessionThreadGoalChange } from '../../../../shared/agent-session/thread-goals/agent-session-thread-goal-wire'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'
import { refuseThreadGoalUnsupported } from '../operations/structured-agent-session-thread-goal'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'

type GoalHost = Pick<
  StructuredAgentSessionHost,
  'send' | 'deps' | 'conversation' | 'changeThreadGoal' | 'observeConversationPublications'
>
type JournalReads = Awaited<ReturnType<StructuredAgentSessionHost['journalReads']>>

const CONTINUE_TURN_WAIT_MS = 30_000
const CONTINUE_CONFIRM_WAIT_MS = 90_000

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
): Pick<UsageLimitContinueDeps, 'send' | 'resumeStoppedGoal' | 'confirmContinuation'> {
  return {
    send: (params) => host.send(CALLER, params),
    confirmContinuation: (id, continueId) => {
      const provider = host.deps.store.getRecord(id)?.provider
      if (provider !== 'opencode' && provider !== 'opencode2' && provider !== 'devin') {
        return undefined
      }
      return host
        .conversation(id)
        .then(({ journal: { reads } }) =>
          continueTurnRuns(host, id, continueId, reads, CONTINUE_CONFIRM_WAIT_MS, true)
        )
        .catch(() => false)
    },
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

/** Whether the continue's turn starts running within `timeoutMs`; false once the continue is refused. As
 *  the reference does, the goal activates on the started turn, whose row trails the send's acceptance. */
function continueTurnRuns(
  host: GoalHost,
  sessionId: string,
  continueId: string,
  reads: JournalReads,
  timeoutMs = CONTINUE_TURN_WAIT_MS,
  allowFastCompletion = false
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
    const timer = setTimeout(() => finish(false), timeoutMs)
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
          const sub = await reads.submission(continueId)
          if (
            !sub ||
            (sub.dispatchState !== 'pending' && sub.dispatchState !== 'accepted') ||
            sub.notAnswered
          ) {
            return finish(false)
          }
          if (sub.dispatchState === 'accepted') {
            if (!allowFastCompletion) {
              if ((await reads.runningTurn({ root: true })) !== null) {
                return finish(true)
              }
            } else {
              const turn = await reads.newestTurn()
              const userIds = new Set(
                [agentJournalSubmissionKey(continueId), continueId, sub.providerItemId].filter(
                  (v): v is string => Boolean(v)
                )
              )
              const matches =
                turn !== null &&
                ((turn.userItemId !== undefined && userIds.has(turn.userItemId)) ||
                  (turn.userItemId === undefined &&
                    turn.startedAt !== undefined &&
                    turn.startedAt >= sub.submittedAt))
              if (matches) {
                if (turn.state === 'running') {
                  return finish(true)
                }
                if (turn.state === 'completed') {
                  return finish(turn.outcome === 'success')
                }
                return finish(false)
              }
              if (turn === null && (await reads.runningTurn({ root: true })) !== null) {
                return finish(true)
              }
            }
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
    } else {
      void check()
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
