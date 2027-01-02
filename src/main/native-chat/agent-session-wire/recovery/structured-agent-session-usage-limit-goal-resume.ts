import { createHash } from 'node:crypto'
import { dispatchWasWithdrawn } from '#shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import { STRUCTURED_AGENT_SESSION_STARTUP_CEILING_MS } from '../startup/structured-agent-session-startup-attempt-contract'
import { CHILD_EVICTION_TIMEOUT_MS } from '../termination/structured-agent-session-host-teardown'
import { structuredAgentSessionPayloadFingerprint } from '../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import type { AgentSessionThreadGoalChange } from '../../../../shared/agent-session/thread-goals/agent-session-thread-goal-wire'
import { readAgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { readBackgroundStartHold } from '../../../runtime/agent-session/records/agent-session-background-start-hold'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'
import { unsentContinueTag } from './structured-agent-session-usage-limit-chain'
import { refuseThreadGoalUnsupported } from '../operations/structured-agent-session-thread-goal'
import { refuseUnsupportedTargetPick } from '../operations/structured-agent-session-target-selection'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type {
  ContinueStartReport,
  UsageLimitContinueDeps
} from './structured-agent-session-usage-limit-continue-deps'

type GoalHost = Pick<
  StructuredAgentSessionHost,
  'send' | 'deps' | 'conversation' | 'observeConversationPublications'
> & { mutations: Pick<StructuredAgentSessionHost['mutations'], 'changeThreadGoal'> }
type JournalReads = Awaited<ReturnType<StructuredAgentSessionHost['journalReads']>>

const GOAL_WAIT_MS = 30_000
// Delivery may retire the old child before the new startup clock begins.
const START_WAIT_MS = CHILD_EVICTION_TIMEOUT_MS + STRUCTURED_AGENT_SESSION_STARTUP_CEILING_MS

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
  | 'send'
  | 'resumeStoppedGoal'
  | 'readUnresponsiveCut'
  | 'canSwitchTo'
  | 'distroAsleep'
  | 'moveRefused'
  | 'moveTaken'
  | 'moveSubmitted'
> {
  return {
    distroAsleep: async (id) =>
      (await readBackgroundStartHold(context.deps, id, 'usage-limit-continue')) !== null,
    send: (params) => host.send(CALLER, params),
    moveRefused: async (id, clientMessageId) => {
      try {
        const submission = await (
          await host.conversation(id)
        ).journal.reads.submission(clientMessageId)
        // A start that failed before the agent read the message reopened the cut, too.
        return (
          !!submission &&
          (readAgentSessionFailureFact(submission.rejection)?.kind === 'agentSwitchFailed' ||
            unsentContinueTag(submission) !== undefined)
        )
      } catch {
        return false
      }
    },
    moveTaken: async (id, clientMessageId) => {
      try {
        const submission = await (
          await host.conversation(id)
        ).journal.reads.submission(clientMessageId)
        return submission?.dispatchState === 'accepted'
      } catch {
        return false
      }
    },
    moveSubmitted: async (id, clientMessageId) => {
      try {
        const { journal } = await host.conversation(id)
        return (await journal.reads.submission(clientMessageId)) !== undefined
      } catch {
        return true
      }
    },
    readUnresponsiveCut: async (id, target) =>
      (await context.sessions.get(id)?.journal.reads.unresponsiveCut(target)) ?? null,
    canSwitchTo: (record, agent) =>
      refuseUnsupportedTargetPick(context.deps, record, agent) === null,
    resumeStoppedGoal: (id, continueId, report) =>
      resumeUsageLimitedThreadGoal(host, id, continueId, context.now(), report).catch(
        (error: unknown) => {
          host.deps.logger.warn('resuming the usage-limited goal failed', {
            scope: 'usage-limit-continue',
            sessionId: id,
            error
          })
        }
      )
  }
}

// Goal resume and start confirmation share one observer and one active deadline.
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
    const finish = (result: Parameters<ContinueStartReport>[0] = 'start_unconfirmed'): void => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        release()
        report?.(result)
        report = undefined
        resolve(false)
      }
    }
    const endGoalWait = (): void => {
      resume = false
      resolve(false)
      if (!report) {
        return finish()
      }
      timer = setTimeout(() => finish(), START_WAIT_MS - GOAL_WAIT_MS)
      timer.unref?.()
    }
    let timer = resume
      ? setTimeout(endGoalWait, GOAL_WAIT_MS)
      : setTimeout(() => finish(), START_WAIT_MS)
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
            return finish(dispatchWasWithdrawn(send) ? 'not_continued' : 'failed_other')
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
                report?.('turn_started')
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
      next: ({ kind, commit }) => {
        if (kind === 'end') {
          return finish()
        }
        const publication = commit?.publication
        if (
          resume ||
          kind === 'reset' ||
          publication?.resetPrompts ||
          publication?.promptDispatches?.some((d) => d.clientMessageId === continueId) ||
          publication?.items.some((item) => item.body.kind === 'turn')
        ) {
          void check()
        }
      },
      error: () => finish()
    })
    if (settled) {
      release()
    }
  })
}

async function waitForGoalResume(
  host: GoalHost,
  sessionId: string,
  continueId: string,
  report?: ContinueStartReport
) {
  const { store, adapter, agents } = host.deps
  const record = store.getRecord(sessionId)
  if (!record) {
    return report?.('start_unconfirmed')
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
  return record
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
  const record = await waitForGoalResume(host, sessionId, continueId, report).catch(
    (error: unknown) => {
      report?.('start_unconfirmed')
      throw error
    }
  )
  if (!record) {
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
    host.deps.logger.warn('resuming the usage-limited goal failed', {
      scope: 'usage-limit-continue',
      sessionId,
      refusal: result.refusal
    })
  }
}
