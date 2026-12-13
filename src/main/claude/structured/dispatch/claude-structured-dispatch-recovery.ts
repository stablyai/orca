import {
  createStructuredAgentSessionLogger,
  neverThrowingStructuredAgentSessionLogger,
  type StructuredAgentSessionLogger
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { providerExitObserved } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-failure-text'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import type { AgentJournalDispatchRejection } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import { claudeUserMessageWasProvablyUnwritten } from '../../sdk-transport/claude-agent-sdk-user-message-queue'
import {
  ClaudeEffortValidationError,
  isAgentSessionOptionRejectedError
} from '../../../native-chat/agent-session-wire/options/structured-agent-session-option-error'
import { ClaudeControlRequestError } from '../../sdk-transport/claude-agent-sdk-control-requests'
import { StructuredAgentSessionInputNotAdmitted } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import { keptClaudeAgentRelay } from '../../relay/claude-kept-agent-connection'
import {
  noteFaultedClaudeAgentReplaced,
  noteKeptClaudeAgentReplaced
} from '../../relay/claude-agent-replacement-note'
import type { ClaudeSession } from '../claude-structured-session-state'
import { claudeDispatchRejection } from './claude-structured-dispatch-content'

const defaultLogger = createStructuredAgentSessionLogger()

export type ClaudeWriteFailureContext = {
  logger: StructuredAgentSessionLogger
  sessionId?: string
  clientMessageId?: string
  session: ClaudeSession
}

export function claudeWriteFailureContext(
  session: ClaudeSession,
  input: { sessionId?: string; clientMessageId?: string },
  logger?: StructuredAgentSessionLogger
): ClaudeWriteFailureContext {
  return {
    logger: logger ?? defaultLogger,
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    ...(input.clientMessageId ? { clientMessageId: input.clientMessageId } : {}),
    session
  }
}

/** Trace a live-root transport fault that did not immediately produce a process exit. */
export function logClaudeConnectionFault(
  sessionId: string,
  error: Error,
  logger?: StructuredAgentSessionLogger
): void {
  if (!providerExitObserved(error)) {
    neverThrowingStructuredAgentSessionLogger(logger ?? defaultLogger).warn(
      'Claude stream-json connection faulted while its process stayed live',
      {
        scope: 'claude-connection-fault',
        sessionId,
        error
      }
    )
  }
}

export function claudeWriteFailureRejection(
  error: unknown,
  context: ClaudeWriteFailureContext
): AgentJournalDispatchRejection {
  neverThrowingStructuredAgentSessionLogger(context.logger).warn(
    'message could not be handed to Claude',
    {
      scope: 'claude-dispatch-write-failed',
      ...(context.sessionId ? { sessionId: context.sessionId } : {}),
      ...(context.clientMessageId ? { clientMessageId: context.clientMessageId } : {}),
      connectionClosed: context.session.connection.closed,
      connectionFaulted: context.session.connection.faulted === true,
      rootVerdict: context.session.connection.exitVerdict.root,
      error
    }
  )
  return claudeDispatchRejection(agentSessionFailureFact('writeFailed'))
}

/** A connection whose input transport faulted while its process stayed live (for instance after a daemon stall). */
export function faultedLiveClaudeAgent(session: ClaudeSession): boolean {
  return session.connection.faulted === true && session.connection.exitVerdict.root === 'live'
}

/** Never written to a kept or faulted live agent: it ended, or a write before the message never reached it. */
export function claudeAgentCannotTake(session: ClaudeSession, error: unknown): boolean {
  const unwritten =
    claudeUserMessageWasProvablyUnwritten(error) ||
    (error instanceof Error && claudeUserMessageWasProvablyUnwritten(error.cause))
  if (keptClaudeAgentRelay(session.connection) !== null) {
    return session.connection.closed || unwritten
  }
  if (!faultedLiveClaudeAgent(session)) {
    return false
  }
  if (error instanceof ClaudeEffortValidationError) {
    return false
  }
  if (
    isAgentSessionOptionRejectedError(error) &&
    error.cause instanceof ClaudeControlRequestError
  ) {
    return false
  }
  return unwritten || isAgentSessionOptionRejectedError(error)
}

/** The kept or faulted agent can't take it: once it is proven ended, a new one does. */
export async function replaceUnusableClaudeAgent(
  session: ClaudeSession,
  error: unknown,
  failureContext: ClaudeWriteFailureContext,
  replaceOnUnwritten: boolean
): Promise<{ state: 'rejected' } & ReturnType<typeof claudeWriteFailureRejection>> {
  if (!(await session.connection.close().catch(() => false))) {
    // Still possibly running: a second agent beside it would split the conversation.
    return { state: 'rejected', ...claudeWriteFailureRejection(error, failureContext) }
  }
  if (!replaceOnUnwritten) {
    return { state: 'rejected', ...claudeWriteFailureRejection(error, failureContext) }
  }
  if (keptClaudeAgentRelay(session.connection) !== null) {
    noteKeptClaudeAgentReplaced(session)
  } else {
    noteFaultedClaudeAgentReplaced(session)
  }
  throw new StructuredAgentSessionInputNotAdmitted(undefined, 'replaced')
}
