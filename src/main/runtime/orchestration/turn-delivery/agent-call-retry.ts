import { isRetryableStartRejectionKind } from '#shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import {
  resolveAgentCallRetryAttempts,
  resolveAgentCallRetryDelayMs
} from '#shared/orchestration/orchestration-timing-budgets'
import { OrchestrationError } from '../orchestration-error'

/** Whether a thrown agent-call error is a proven non-delivery a fresh attempt can retry. Only the
 *  typed `dispatch_preamble_undelivered` verdict carries a kind; unknown/refused stay unreplayed,
 *  since a turn may already have landed. */
export function isTransientAgentCallError(error: unknown): boolean {
  return (
    error instanceof OrchestrationError &&
    error.code === 'dispatch_preamble_undelivered' &&
    isRetryableStartRejectionKind(readFailureKind(error.data))
  )
}

function readFailureKind(data: unknown): unknown {
  return typeof data === 'object' && data !== null && 'failureKind' in data
    ? data.failureKind
    : undefined
}

/** Attempts and pause for a transient agent-call failure, from ORCA_AGENT_CALL_RETRY_ATTEMPTS and
 *  ORCA_AGENT_CALL_RETRY_DELAY_MS, so an operator can turn retries up, down, or off. */
export function agentCallRetrySettings(): { attempts: number; delayMs: number } {
  return {
    attempts: resolveAgentCallRetryAttempts(Number(process.env.ORCA_AGENT_CALL_RETRY_ATTEMPTS)),
    delayMs: resolveAgentCallRetryDelayMs(Number(process.env.ORCA_AGENT_CALL_RETRY_DELAY_MS))
  }
}

/** Run an agent call, retrying a proven non-delivery (a fresh send, new message id) up to the
 *  configured attempts; a content/withdrawal/permanent failure or exhausted attempts rethrows so
 *  the caller's existing failure receipt still signals the coordinator. */
export async function withTransientAgentCallRetry<T>(
  run: () => Promise<T>,
  settings: { attempts: number; delayMs: number } = agentCallRetrySettings()
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await run()
    } catch (error) {
      if (attempt >= settings.attempts || !isTransientAgentCallError(error)) {
        throw error
      }
      if (settings.delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, settings.delayMs))
      }
    }
  }
}
