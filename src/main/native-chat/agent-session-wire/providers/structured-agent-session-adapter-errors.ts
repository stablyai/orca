import type { AgentSessionAccountKind } from '../../../../shared/agent-session/failures/agent-session-availability'
import type { AgentSessionRefusalReason } from '../../../../shared/agent-session/failures/agent-session-refusal-details'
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
  constructor(message: string) {
    super(message)
    this.name = 'AgentSessionPromptAnswerRejectedError'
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
    super(options.message ?? (cause instanceof Error ? cause.message : String(cause)), { cause })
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

/** The saved Command's fingerprint a refused start carries, from any error in its chain: the
 *  resolution or exit that named the Command marks it, wrappers only keep it as their cause. */
export function commandFingerprintOf(error: unknown, depth = 0): string | undefined {
  if (depth >= 6 || !(error instanceof Error)) {
    return undefined
  }
  if ('commandFingerprint' in error && typeof error.commandFingerprint === 'string') {
    return error.commandFingerprint
  }
  return commandFingerprintOf(error.cause, depth + 1)
}

/** Marks a refusal about the saved Command with that Command's fingerprint. */
export function withCommandFingerprint<TError extends Error>(
  error: TError,
  fingerprint: string | undefined
): TError {
  return fingerprint ? Object.assign(error, { commandFingerprint: fingerprint }) : error
}

const LAUNCH_ACCOUNT_FENCED = 'AgentSessionLaunchAccountFenced'

/** A replayed start resolved its launch to another account than the one its replay was allowed
 *  for (see `StructuredAgentSessionStartupAttempt.accountFence`). Nothing spawned; the host ends
 *  the start with the answer it was replaying. */
export function launchAccountFencedError(): AgentSessionPreSpawnError {
  const fenced = new Error('the account changed before a replayed start launched')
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
