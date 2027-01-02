import type { AgentSessionAccountKind } from '../../../../shared/agent-session/failures/agent-session-availability'
import {
  promptAnswerProblemOf,
  type AgentSessionPromptAnswerProblem
} from '#shared/agent-session/failures/agent-session-prompt-answer-problem'
import type { AgentSessionRefusalReason } from '../../../../shared/agent-session/failures/agent-session-refusal-details'
import { errorMessage } from '../../../../shared/errors/error-message'
import { findInErrorChain } from '../../../provider-process/provider-error-chain'

export class AgentSessionAcquisitionRefusal extends Error {
  readonly code = 'agent_session_operation_invalid'

  constructor(
    message: string,
    /** UI refusal reason; message stays in logs. Defaults to providerStartFailed. */
    readonly reason: AgentSessionRefusalReason<'agent_session_operation_invalid'> = 'providerStartFailed',
    readonly account?: AgentSessionAccountKind
  ) {
    super(message)
    this.name = 'AgentSessionAcquisitionRefusal'
  }

  static historyTooLarge(message: string): AgentSessionAcquisitionRefusal {
    return new AgentSessionAcquisitionRefusal(message, 'historyTooLarge')
  }
}

export class AgentSessionPromptUnavailableError extends Error {
  constructor(itemId: string) {
    super(`The provider is no longer waiting on ${itemId}.`)
    this.name = 'AgentSessionPromptUnavailableError'
  }
}

/** Reject before journal commit when a provider reply cannot be constructed. */
export class AgentSessionPromptAnswerRejectedError extends Error {
  readonly answerProblem?: AgentSessionPromptAnswerProblem

  constructor(message: string, options?: ErrorOptions) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined)
    this.name = 'AgentSessionPromptAnswerRejectedError'
    this.answerProblem = findInErrorChain(options?.cause, (inner) => promptAnswerProblemOf(inner))
  }
}

export type AgentSessionPreSpawnReason = Extract<
  AgentSessionRefusalReason<'agent_session_operation_invalid'>,
  | 'managedAccountEnvOverride'
  | 'accountSwitchInProgress'
  | 'managedAccountUnsupported'
  | 'launchFolderMissing'
  | 'historyInOtherAccount'
  | 'claudeAccountFolderMissing'
  | 'claudeAccountSetupFailed'
  | 'codexSystemHomeMissing'
  | 'pinnedAccountUnavailable'
  | 'agentCommandNotRunnable'
  | 'cliMissing'
  | 'runtimeNotInstalled'
  | 'conversationOpenInTerminal'
  | 'launchPreparationFailed'
>

/** First-hand proof that acquisition spawned no process. */
export class AgentSessionPreSpawnError extends Error {
  /** Absent reasons are log-only; wrapped pre-spawn errors retain theirs. */
  readonly reason: AgentSessionPreSpawnReason | undefined

  constructor(
    cause: unknown,
    options: { reason?: AgentSessionPreSpawnReason; message?: string } = {}
  ) {
    super(options.message ?? errorMessage(cause), { cause })
    this.name = 'AgentSessionPreSpawnError'
    this.reason = options.reason ?? (isAgentSessionPreSpawnError(cause) ? cause.reason : undefined)
  }
}

export function isAgentSessionPreSpawnError(error: unknown): error is AgentSessionPreSpawnError {
  return error instanceof Error && error.name === 'AgentSessionPreSpawnError'
}

/** Orca's own launch preparation on the host failed; a refusal it already named keeps its reason. */
export function launchPreparationFailure(error: unknown): AgentSessionPreSpawnError {
  return isAgentSessionPreSpawnError(error) && error.reason
    ? error
    : new AgentSessionPreSpawnError(error, { reason: 'launchPreparationFailed' })
}

const LAUNCH_ACCOUNT_FENCED = 'AgentSessionLaunchAccountFenced'

/** A replayed start resolved its launch to another account than the one its replay was allowed
 *  for (see `StructuredAgentSessionStartupAttempt.accountFence`). Nothing spawned; the host ends
 *  the start with the answer it was replaying. */
export function launchAccountFencedError(
  message = 'the account changed before a replayed start launched'
): AgentSessionPreSpawnError {
  const fenced = new Error(message)
  fenced.name = LAUNCH_ACCOUNT_FENCED
  return new AgentSessionPreSpawnError(fenced, { reason: 'accountSwitchInProgress' })
}

export function isLaunchAccountFenced(error: unknown): boolean {
  return (
    findInErrorChain(error, (cause) =>
      cause.name === LAUNCH_ACCOUNT_FENCED ? true : undefined
    ) === true
  )
}
