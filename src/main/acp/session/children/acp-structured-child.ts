import type { SubmissionRejectionFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import type { StructuredAgentSessionProviderOpenResult } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-provider-open-contract'
import type {
  StructuredAgentSessionAdapter,
  StructuredAgentSessionSetOptionInput
} from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { AcpAgentError, acpErrorDataWords } from '../../transport/acp-errors'
import {
  applyAcpSessionOption,
  type AcpOptionWriteBound
} from '../../options/acp-session-option-write'
import { acpAuthenticationRequired, acpSignInRequiredFailure } from '../../turns/acp-prompt-failure'
import type { AcpStructuredSession } from '../acp-structured-session-contract'

export type AcpStructuredChild = Pick<
  AcpStructuredSession,
  | 'events'
  | 'sessionId'
  | 'fence'
  | 'acquisitionGeneration'
  | 'spec'
  | 'cwd'
  | 'permissionModes'
  | 'permission'
  | 'launchArgsGrantFullAccess'
  | 'endedBeforeAcquire'
  | 'connection'
  | 'closeRequested'
  | 'failureClose'
  | 'journalClosed'
  | 'historyCatchUp'
  | 'ended'
  | 'exitObservedAt'
> & {
  lane: AcpStructuredSession['lane'] | null
  turns: AcpStructuredSession['turns'] | null
  options: AcpStructuredSession['options']
  prompts: AcpStructuredSession['prompts']
  childStops?: AcpStructuredSession['childStops']
  unbindReadingControl?: () => void
  open: (signal: AbortSignal) => Promise<StructuredAgentSessionProviderOpenResult>
  resumed?: boolean
  unavailableResumedModel?: string
  closing?: Promise<boolean>
  dispose: () => void
}

export function isAcpReadySession(
  session: AcpStructuredChild | null | undefined
): session is AcpStructuredSession & AcpStructuredChild {
  return session != null && session.lane !== null && session.turns !== null
}

export function canSetAcpOptionWhileIdle(
  session: AcpStructuredChild | undefined,
  input: StructuredAgentSessionSetOptionInput
): boolean {
  return !!(
    session &&
    isAcpReadySession(session) &&
    session.fence === input.fence &&
    session.journalClosed === null &&
    !session.closeRequested &&
    !session.turns.running &&
    input.key === 'model' &&
    session.options.write('model', input.value)?.method === 'config'
  )
}

export async function setAcpChildOption(
  session: AcpStructuredSession & AcpStructuredChild,
  input: StructuredAgentSessionSetOptionInput,
  bound: AcpOptionWriteBound
): Promise<Readonly<Record<string, string>>> {
  try {
    return await applyAcpSessionOption(session, input, bound)
  } catch (error) {
    if (
      session.resumed &&
      session.spec.agent === 'antigravity' &&
      session.fence === input.fence &&
      input.key === 'model' &&
      error instanceof AcpAgentError &&
      [error.message, acpErrorDataWords(error.data)].some(
        (detail) => detail?.trim() === `Unknown model ID: ${input.value}`
      )
    ) {
      session.unavailableResumedModel = input.value
    }
    throw error
  }
}

/** Agy's resumed process can stay stuck with an incomplete list until the next acquisition. */
export function acpChildRequiresModelTransitionRestart(
  session: AcpStructuredChild | undefined,
  {
    fence,
    executionOptions
  }: Parameters<NonNullable<StructuredAgentSessionAdapter['requiresModelTransitionRestart']>>[0]
): boolean {
  const model = executionOptions?.model
  return (
    !!model &&
    isAcpReadySession(session) &&
    session.fence === fence &&
    session.unavailableResumedModel === model &&
    session.options.appliedInput.get('model') !== model &&
    !session.options.read().models.some(({ id }) => id === model)
  )
}

export function acpStartupFailure(
  session: AcpStructuredChild,
  error: unknown
): SubmissionRejectionFact | undefined {
  if (error instanceof AcpAgentError && acpAuthenticationRequired(session.spec.dialect, error)) {
    // Use the agent's sign-in answer, excluding preceding diagnostic output.
    return acpSignInRequiredFailure(session.spec.dialect, error)
  }
  return undefined
}

export function assertAcpStartingSession(
  session: AcpStructuredChild,
  abandoned: () => boolean
): void {
  if (
    session.ended ||
    session.closeRequested ||
    session.journalClosed !== null ||
    session.connection.exited ||
    session.connection.closed ||
    abandoned()
  ) {
    throw new Error(
      session.connection.stderrTail() || `${session.spec.command} closed while starting`
    )
  }
}
