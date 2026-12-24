import {
  type ClaudeAcquisitionAttempt,
  type ClaudeAcquisitionRegistry,
  type ClaudeSession,
  type ClaudeSessionExit,
  cancelClaudeAcquisitionAttempt
} from '../claude-structured-session-state'
import type { ClaudeStructuredSessionEvent } from './claude-structured-session-event'
import {
  AgentSessionAcquisitionExitProvenError,
  AgentSessionAcquisitionExitUnprovenError,
  AgentSessionAcquisitionRootExitObservedError
} from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-acquisition-errors'
import { AgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { ClaudeStreamJsonConnection } from '../../claude-stream-json-connection'
import type { ClaudeJournalTranslator } from '../journal/claude-journal-translator-contract'
import type { ClaudePromptRegistry } from '../permissions/claude-prompt-registry'
import { closeProcessRegistry } from '@orca/process-host/close-process-registry'
import { retireClaudeDispatchWaiters } from '../dispatch/claude-structured-dispatch'
import { claudeHeldSends } from '../turns/claude-command-lifecycle'
import {
  claudeHandleMatchesPersisted,
  notePersistedClaudeHandle,
  settledClaudeTurnEndLeaf
} from '../turns/claude-structured-resume-point'
import { settleClaudeTurnEndWaiters } from '../turns/claude-request-end-wait'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { ProviderProcessCloseOptions } from '../../../provider-process/provider-process-close'

/** Root exit releases the lease even with unverified descendants; a failed spawn proves no exit. */
export function claudeRootExitObserved(
  connection: ClaudeStreamJsonConnection | null | undefined
): boolean {
  const verdict = connection?.exitVerdict
  return verdict?.root === 'exited' && verdict.processless !== true
}

export function claudeAcquisitionCleanupError(
  connection: ClaudeStreamJsonConnection | null | undefined,
  cause: unknown
): Error {
  const verdict = connection?.exitVerdict
  return verdict?.processless === true
    ? new AgentSessionPreSpawnError(cause)
    : claudeRootExitObserved(connection) || verdict?.killDelivered
      ? new AgentSessionAcquisitionRootExitObservedError(
          cause,
          verdict?.root === 'exited' ? 'exit-observed' : 'kill-delivered'
        )
      : new AgentSessionAcquisitionExitUnprovenError(cause)
}

/** Completion and physical evidence are separate answers on a writer-terminal close. */
export function claudeCloseReport(
  connection: ClaudeStreamJsonConnection | null | undefined,
  closed: boolean,
  cause: unknown
): Error | undefined {
  const verdict = connection?.exitVerdict
  if (closed && !verdict?.processless && (verdict?.root === 'exited' || !verdict?.killDelivered)) {
    return undefined
  }
  return claudeAcquisitionCleanupError(connection, cause)
}

/** Retain unproven acquisitions so a later Stop can retry cleanup. */
export async function resolveClaudeAcquisitionError(input: {
  error: unknown
  sessionId: string
  sessions: Map<string, ClaudeSession>
  attempt: ClaudeAcquisitionAttempt
  translator: ClaudeJournalTranslator | null
  prompts: ClaudePromptRegistry
  releaseAcquisition: () => void
}): Promise<unknown> {
  let acquisitionError = input.error
  if (input.sessions.get(input.sessionId)?.connection !== input.attempt.connection) {
    input.translator?.dispose()
    for (const prompt of input.prompts.clear()) {
      prompt.settle(null)
    }
    const closed = (await input.attempt.connection?.close()) ?? true
    acquisitionError =
      claudeCloseReport(input.attempt.connection, closed, input.error) ?? input.error
  }
  if (!(acquisitionError instanceof AgentSessionAcquisitionExitUnprovenError)) {
    input.releaseAcquisition()
  }
  return acquisitionError
}

export function settleClaudeExitedSession(session: ClaudeSession): void {
  session.delivery.dispose()
  retireClaudeDispatchWaiters(session)
  session.historyCatchUp?.abort()
  settleClaudeTurnEndWaiters(session)
  for (const prompt of session.prompts.clear()) {
    prompt.settle(null)
  }
  session.translator?.dispose()
}

type CloseClaudePublishedSessionInput = {
  sessions: Map<string, ClaudeSession>
  sessionId: string
  persistHandle?: (handle: {
    sessionId: string
    providerSessionId: string
    leafUuid: string | null
    fence: number
  }) => Promise<void>
  onEvent?: (event: ClaudeStructuredSessionEvent) => void
  logger?: StructuredAgentSessionLogger
  settledExitErrors?: Map<string, Error>
  closeOptions?: ProviderProcessCloseOptions
  trackBackgroundWrite?: (write: Promise<void>) => void
}

async function finalizeClaudePublishedSession(
  input: CloseClaudePublishedSessionInput,
  session: ClaudeSession
): Promise<boolean> {
  session.historyCatchUp?.abort()
  session.delivery.dispose()
  settleClaudeTurnEndWaiters(session)
  // Null settles callbacks without writing responses during SDK cleanup.
  for (const prompt of session.prompts.clear()) {
    prompt.settle(null)
  }
  const connectionClosed = await session.connection.close(input.closeOptions)
  session.unbindReadingControl?.()
  const rootExitVerdict = claudeCloseReport(
    session.connection,
    connectionClosed,
    new Error('provider close unproven')
  )
  if (rootExitVerdict instanceof AgentSessionAcquisitionExitUnprovenError) {
    return false
  }
  if (rootExitVerdict) {
    input.settledExitErrors?.set(input.sessionId, rootExitVerdict)
  }
  // Retain held sends through close until the host receives the exit report.
  session.events?.observeExit?.(claudeHeldSends(session))
  retireClaudeDispatchWaiters(session)
  // Closing the session does not prove an outcome for unfinished child work.
  session.childWork.clear()
  session.schedules.clear()
  session.backgroundTasks.clear()
  // Finalize before saving the resume point; persistence failure cannot undo a proven exit.
  session.closeFinalized = true
  input.sessions.delete(input.sessionId)
  let callbackError: unknown
  let callbackThrew = false
  const deliver = (event: ClaudeStructuredSessionEvent): void => {
    try {
      input.onEvent?.(event)
    } catch (error) {
      callbackThrew = true
      callbackError ??= error
    }
  }
  if (!session.closeEnded) {
    session.closeEnded = true
    const observedAt = Date.now()
    session.events?.observeExit?.(undefined, observedAt)
    const ended: ClaudeStructuredSessionEvent = {
      type: 'ended',
      sessionId: input.sessionId,
      reason: 'claude session closed',
      cause: 'requested-close',
      ...(rootExitVerdict instanceof AgentSessionAcquisitionRootExitObservedError &&
      rootExitVerdict.deathEvidenceKind === 'kill-delivered'
        ? { deathEvidenceKind: 'kill-delivered' as const }
        : {}),
      ...(session.connection.exitVerdict.outcomeLost ? { outcomeLost: true as const } : {}),
      fence: session.fence,
      acquisitionGeneration: session.acquisitionGeneration,
      observedAt
    }
    try {
      try {
        session.translator?.handle(ended)
      } catch (error) {
        callbackThrew = true
        callbackError ??= error
      }
      deliver(ended)
    } finally {
      session.translator?.dispose()
    }
  }
  if (!session.closePersistence) {
    const persistence = persistClosedClaudeSession(input, session)
    session.closePersistence = persistence
    input.trackBackgroundWrite?.(persistence)
  }
  if (rootExitVerdict) {
    throw callbackThrew
      ? claudeAcquisitionCleanupError(session.connection, callbackError)
      : rootExitVerdict
  }
  if (callbackThrew) {
    throw new AgentSessionAcquisitionExitProvenError(callbackError)
  }
  return true
}

async function persistClosedClaudeSession(
  input: CloseClaudePublishedSessionInput,
  session: ClaudeSession
): Promise<void> {
  try {
    const leafUuid = await settledClaudeTurnEndLeaf(session)
    if (claudeHandleMatchesPersisted(session, leafUuid)) {
      return
    }
    const handle = {
      sessionId: input.sessionId,
      providerSessionId: session.providerSessionId,
      leafUuid,
      fence: session.fence
    }
    await input.persistHandle?.(handle)
    if (input.persistHandle) {
      notePersistedClaudeHandle(session, leafUuid)
    }
    input.onEvent?.({ type: 'handle', ...handle })
  } catch (error) {
    input.logger?.warn("saving a closed Claude session's resume point failed", {
      scope: 'claude-close-resume-point',
      sessionId: input.sessionId,
      error
    })
  }
}

export async function closeClaudePublishedSession(
  input: CloseClaudePublishedSessionInput
): Promise<boolean> {
  const session = input.sessions.get(input.sessionId)
  if (!session) {
    return true
  }
  if (session.closeFinalized) {
    return true
  }
  if (session.closeFinalization) {
    return session.closeFinalization
  }
  const finalization = finalizeClaudePublishedSession(input, session)
  session.closeFinalization = finalization
  try {
    return await finalization
  } finally {
    if (session.closeFinalization === finalization && !session.closeFinalized) {
      session.closeFinalization = undefined
    }
  }
}

export function closeClaudePublishedSessionForDeps(
  sessions: Map<string, ClaudeSession>,
  sessionId: string,
  deps: Omit<CloseClaudePublishedSessionInput, 'sessions' | 'sessionId'>
): Promise<boolean> {
  return closeClaudePublishedSession({ sessions, sessionId, ...deps })
}

export async function closeClaudeSession(
  input: CloseClaudePublishedSessionInput & {
    acquisitions: ClaudeAcquisitionRegistry
  }
): Promise<boolean> {
  const attempt = input.acquisitions.get(input.sessionId)
  const cancelled = await cancelClaudeAcquisitionAttempt(attempt)
  const report = claudeCloseReport(
    attempt?.connection,
    cancelled,
    new Error('acquisition cancel unproven')
  )
  if (report instanceof AgentSessionAcquisitionExitUnprovenError) {
    return false
  }
  if (attempt) {
    if (report && input.acquisitions.get(input.sessionId) === attempt) {
      input.settledExitErrors?.set(input.sessionId, report)
    }
    input.acquisitions.deleteIfCurrent(input.sessionId, attempt)
  }
  if (report) {
    throw report
  }
  return closeClaudePublishedSession(input)
}

export async function closeAllClaudeSessions(input: {
  sessions: Map<string, ClaudeSession>
  acquisitions: ClaudeAcquisitionRegistry
  exits: Map<string, ClaudeSessionExit>
  closeSession: (sessionId: string) => Promise<boolean>
  closeExit: (sessionId: string) => Promise<boolean>
}): Promise<void> {
  input.acquisitions.close()
  await closeProcessRegistry({
    attempts: 3,
    hasEntries: () =>
      input.sessions.size > 0 || input.acquisitions.size > 0 || input.exits.size > 0,
    entryIds: () =>
      new Set([
        ...input.sessions.keys(),
        ...input.acquisitions.sessionIds(),
        ...input.exits.keys()
      ]),
    closeEntry: async (sessionId) =>
      input.exits.has(sessionId) ? input.closeExit(sessionId) : input.closeSession(sessionId),
    failureMessage: 'claude structured session shutdown could not prove every child stopped'
  })
}
