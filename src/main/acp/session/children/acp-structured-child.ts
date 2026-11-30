import type { SubmissionRejectionFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import type { StructuredAgentSessionProviderOpenResult } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-provider-open-contract'
import type { StructuredAgentSessionSetOptionInput } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { AcpAgentError } from '../../transport/acp-errors'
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

export function bindAcpChildReadingControl(
  child: AcpStructuredChild,
  lane: NonNullable<AcpStructuredChild['lane']>
): void {
  const { connection } = child
  const unbind = child.events?.bindReadingControl?.({
    pauseReading: () => connection.pauseReading(),
    resumeReading: () => {
      connection.resumeReading()
      lane.retry()
    }
  })
  if (unbind) {
    child.unbindReadingControl = unbind
  }
}
