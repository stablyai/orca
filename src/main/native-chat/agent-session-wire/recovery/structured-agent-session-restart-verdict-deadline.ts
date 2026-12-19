import { forEachWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { PrioritySemaphore } from '../../../../shared/concurrency/priority-semaphore'
import type { StructuredAgentSessionContinuationOutcome } from './structured-agent-session-restart-continuation'
import { STRUCTURED_AGENT_SESSION_RESUME_CONCURRENCY } from './structured-agent-session-restart-resume-runner'

/** Bound post-handover verdict waits well below AGENT_SESSION_RESTART_CONTINUE_TIMEOUT_MS (600s). */
export const RESTART_ANSWER_WAIT_MS = 120_000

export type RestartVerdictTracker = {
  readonly answerWaitMs: number
  /** Bound concurrent journal writes across both per-chat timeouts and deadline settlement. */
  boundSettlement: <T>(task: () => Promise<T>) => Promise<T>
  track: (
    sessionId: string,
    started: {
      verdict: (
        signal?: AbortSignal
      ) => Promise<StructuredAgentSessionContinuationOutcome | undefined>
      settleUnanswered: (
        signal?: AbortSignal
      ) => Promise<StructuredAgentSessionContinuationOutcome | undefined>
    }
  ) => void
  /** Bound post-handover waits to answerWaitMs, aborting stuck waiters and settling unanswered chats. */
  settleWithinDeadline: () => Promise<void>
  /** Cancel any in-flight waiters if handover throws before the deadline phase begins. */
  abort: () => void
}

export function createRestartVerdictTracker(
  onOutcome: (outcome: StructuredAgentSessionContinuationOutcome) => void,
  answerWaitMs: number = RESTART_ANSWER_WAIT_MS,
  disposeSignal?: AbortSignal,
  onDisposed?: (sessionId: string) => void
): RestartVerdictTracker {
  const controller = new AbortController()
  const onDispose = (): void => controller.abort()
  if (disposeSignal) {
    if (disposeSignal.aborted) {
      controller.abort()
    } else {
      disposeSignal.addEventListener('abort', onDispose, { once: true })
    }
  }
  const settleGate = new PrioritySemaphore(STRUCTURED_AGENT_SESSION_RESUME_CONCURRENCY)
  const pending = new Map<
    string,
    (signal?: AbortSignal) => Promise<StructuredAgentSessionContinuationOutcome | undefined>
  >()
  const verdicts: Promise<void>[] = []

  return {
    answerWaitMs,
    async boundSettlement(task) {
      const release = await settleGate.acquire(0)
      try {
        return await task()
      } finally {
        release()
      }
    },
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
      if (pending.size > 0 && !controller.signal.aborted) {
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
          [...pending],
          STRUCTURED_AGENT_SESSION_RESUME_CONCURRENCY,
          async ([sessionId, settleUnanswered]) => {
            const outcome = await settleUnanswered(disposeSignal)
            if (outcome) {
              onOutcome(outcome)
            } else {
              onDisposed?.(sessionId)
            }
          }
        )
        pending.clear()
      }
    },
    abort() {
      disposeSignal?.removeEventListener('abort', onDispose)
      controller.abort()
    }
  }
}
