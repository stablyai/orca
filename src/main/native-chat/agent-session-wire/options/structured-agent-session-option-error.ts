import { AGENT_SESSION_FAILURE_COPY } from '#shared/agent-session/failures/agent-session-failure-copy'
import type { SubmissionRejectionFact } from '#shared/agent-session/failures/agent-session-failure'
import { errorMessage } from '#shared/errors/error-message'

/** Option validation failed before the provider session was mutated. */
export class AgentSessionOptionRejectedError extends Error {
  constructor(
    cause: unknown,
    /** providerStarting means the value is valid but cannot be applied yet. */
    readonly refusalReason: 'optionRejected' | 'providerStarting' = 'optionRejected',
    readonly rejection?: SubmissionRejectionFact,
    /** Which session option failed, when a multi-option preparation reports one refusal. */
    readonly optionKey?: string
  ) {
    super(errorMessage(cause), { cause })
    this.name = 'AgentSessionOptionRejectedError'
  }
}

/** Refused until the person agrees; their message stays in the queue to send again. */
export class AgentSessionOptionNeedsConsentError extends AgentSessionOptionRejectedError {
  readonly keepsMessage = true
  constructor(cause: unknown, rejection?: SubmissionRejectionFact, optionKey?: string) {
    super(cause, 'optionRejected', rejection, optionKey)
  }
}

export function isAgentSessionOptionRejectedError(
  error: unknown
): error is AgentSessionOptionRejectedError {
  return error instanceof Error && error.name === 'AgentSessionOptionRejectedError'
}

export class ClaudeEffortValidationError extends AgentSessionOptionRejectedError {
  constructor() {
    super(AGENT_SESSION_FAILURE_COPY.claudeEffortInvalid)
  }
}
