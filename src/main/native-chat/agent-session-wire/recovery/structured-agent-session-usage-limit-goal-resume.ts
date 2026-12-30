import { createHash } from 'node:crypto'
import { structuredAgentSessionPayloadFingerprint } from '../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import type { AgentSessionThreadGoalChange } from '../../../../shared/agent-session/thread-goals/agent-session-thread-goal-wire'
import { readBackgroundStartHold } from '../../../runtime/agent-session/records/agent-session-background-start-hold'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'
import { refuseThreadGoalUnsupported } from '../operations/structured-agent-session-thread-goal'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type {
  ContinueStartReport,
  UsageLimitContinueDeps
} from './structured-agent-session-usage-limit-continue-deps'

type GoalHost = Pick<
  StructuredAgentSessionHost,
  'send' | 'deps' | 'conversation' | 'observeConversationPublications'
> & { mutations: Pick<StructuredAgentSessionHost['mutations'], 'changeThreadGoal'> }
type UsageLimitDistroReads = Pick<GoalHost['deps'], 'store' | 'resolveWorkspacePath' | 'logger'>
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
  now: () => number,
  reads: UsageLimitDistroReads
): Pick<UsageLimitContinueDeps, 'send' | 'resumeStoppedGoal' | 'distroAsleep'> {
  return {
    distroAsleep: async (id) =>
      (await readBackgroundStartHold(reads, id, 'usage-limit-continue')) !== null,
    send: (params) => host.send(CALLER, params),
    resumeStoppedGoal: (id, continueId, report) =>
      resumeUsageLimitedThreadGoal(host, id, continueId, now(), report).catch((error: unknown) => {
        report?.(undefined)
        host.deps.logger.warn('resuming the usage-limited goal failed', {
          scope: 'usage-limit-continue',
          sessionId: id,
          error
        })
      })
  }
}

/** Whether the continue's turn starts running within 30 s; false once the continue is refused. As
 *  the reference does, the goal activates on the started turn, whose row trails the send's acceptance. */
function continueTurnRuns(
  host: GoalHost,
  sessionId: string,
  continueId: string,
  reads: JournalReads,
  resume: boolean,
  report?: ContinueStartReport
): Promise<boolean> {
  return new Promise((resolve) => {
    let release = (): void => {}
    let settled = false
    let checking = false
    let recheck = false
    const finish = (started?: boolean): void => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        release()
        report?.(started)
        resolve(false)
      }
    }
    const timer = setTimeout(() => finish(), CONTINUE_TURN_WAIT_MS)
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
          const send = await reads.submission(continueId)
          if (send?.dispatchState === 'rejected') {
            return finish(false)
          }
          if (!send || send.dispatchState === 'unknown') {
            return finish()
          }
          if (send.dispatchState === 'accepted') {
            // A running root resumes the goal even when another message opened it.
            if (resume && (await reads.runningTurn({ root: true }))) {
              resume = false
              resolve(true)
            }
            if (report) {
              const turn = await reads.newestTurn().catch(() => null)
              if (
                turn?.userItemId &&
                (turn.userItemId === agentJournalSubmissionKey(continueId) ||
                  turn.userItemId === send.providerItemId)
              ) {
                report(true)
                report = undefined
              }
            }
            if (!resume && !report) {
              return finish()
            }
          }
        } while (recheck && !settled)
      } catch {
        finish()
      } finally {
        checking = false
      }
    }
    release = host.observeConversationPublications(sessionId, {
      next: ({ kind }) => (kind === 'end' ? finish() : void check()),
      error: () => finish()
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
  now: number,
  report?: ContinueStartReport
): Promise<void> {
  const { store, adapter, agents, logger } = host.deps
  const record = store.getRecord(sessionId)
  if (!record) {
    return report?.(undefined)
  }
  const supported = !refuseThreadGoalUnsupported(adapter, agents, record.provider)
  if (!supported && !report) {
    return
  }
  const { reads } = (await host.conversation(sessionId)).journal
  const resume = supported && (await reads.threadGoalSource()).goal?.status === 'usageLimited'
  if (!resume && !report) {
    return
  }
  if (!(await continueTurnRuns(host, sessionId, continueId, reads, resume, report))) {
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
