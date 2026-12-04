import { forEachWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import type { StructuredAgentSessionContinuationOutcome } from './structured-agent-session-restart-continuation'
import { STRUCTURED_AGENT_SESSION_RESUME_CONCURRENCY } from './structured-agent-session-restart-resume-runner'

/** Bound post-handover verdict waits well below AGENT_SESSION_RESTART_CONTINUE_TIMEOUT_MS (600s). */
export const RESTART_ANSWER_WAIT_MS = 120_000

export type RestartVerdictTracker = {
  track: (
    sessionId: string,
    started: {
      verdict: (
        signal?: AbortSignal
      ) => Promise<StructuredAgentSessionContinuationOutcome | undefined>
      settleUnanswered: () => Promise<StructuredAgentSessionContinuationOutcome>
    }
  ) => void
  /** Bound post-handover waits to answerWaitMs, aborting stuck waiters and settling unanswered chats. */
  settleWithinDeadline: () => Promise<void>
  /** Cancel any in-flight waiters if handover throws before the deadline phase begins. */
  abort: () => void
}

export function createRestartVerdictTracker(
  onOutcome: (outcome: StructuredAgentSessionContinuationOutcome) => void,
  answerWaitMs: number = RESTART_ANSWER_WAIT_MS
): RestartVerdictTracker {
  const controller = new AbortController()
  const pending = new Map<string, () => Promise<StructuredAgentSessionContinuationOutcome>>()
  const verdicts: Promise<void>[] = []

  return {
    track(sessionId, started) {
      pending.set(sessionId, started.settleUnanswered)
      verdicts.push(
        started.verdict(controller.signal).then((outcome) => {
          if (!outcome) {
            return
          }
          pending.delete(sessionId)
          onOutcome(outcome)
        })
      )
    },
    async settleWithinDeadline() {
      if (pending.size > 0) {
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          timer = setTimeout(() => {
            controller.abort()
          }, answerWaitMs)
          timer.unref?.()
          await Promise.all(verdicts)
        } finally {
          if (timer !== undefined) {
            clearTimeout(timer)
          }
        }
      } else {
        await Promise.all(verdicts)
      }
      if (pending.size > 0) {
        await forEachWithConcurrency(
          [...pending.values()],
          STRUCTURED_AGENT_SESSION_RESUME_CONCURRENCY,
          async (settleUnanswered) => {
            onOutcome(await settleUnanswered())
          }
        )
        pending.clear()
      }
    },
    abort() {
      controller.abort()
    }
  }
}
