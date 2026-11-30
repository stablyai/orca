import { withLostProviderOutcome } from '../../../provider-process/provider-process-exit-status'
import type { CodexAppServerConnectionHandlers } from '../../app-server/codex-app-server-connection-types'
import { codexStartFailure } from '../../app-server/codex-startup-outcome'
import { handleCodexSessionExit } from '../session-lifecycle/codex-structured-session-close'
import { codexAcquisitionExitFailure } from './codex-structured-acquisition-lifecycle'
import type { StructuredAgentSessionAcquireInput } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type {
  CodexAcquisitionAttempt,
  CodexAcquisitionRegistry,
  CodexSession,
  CodexStructuredSessionAdapterDeps
} from '../session-lifecycle/codex-structured-session-state'
import type { CodexStructuredNotificationRetry } from '../session-lifecycle/codex-structured-notification-retry'

export function codexAcquisitionProcessExit(input: {
  acquireInput: StructuredAgentSessionAcquireInput
  acquisitionGeneration: string
  attempt: CodexAcquisitionAttempt
  acquisitions: CodexAcquisitionRegistry
  sessions: Map<string, CodexSession>
  deps: CodexStructuredSessionAdapterDeps
  notificationRetries: CodexStructuredNotificationRetry
  onUnexpectedExit: (error: Error) => void
}): NonNullable<CodexAppServerConnectionHandlers['onExit']> {
  const {
    acquireInput,
    acquisitionGeneration,
    attempt,
    acquisitions,
    sessions,
    deps,
    notificationRetries
  } = input
  const { sessionId } = acquireInput.identity
  const acquisition = attempt.window
  return (error, exit) => {
    attempt.historyCatchUp?.abort()
    acquisition.appliedSettings.end()
    try {
      // Orca's own close or cancel ends no start; Codex ending on its own does, from the
      // moment its process is seen, before spawn bookkeeping finishes.
      if (!exit?.expected && !attempt.cancelled) {
        input.onUnexpectedExit(error)
        acquireInput.events?.observeRootExit?.()
        acquisitions.endings.record(sessionId, acquisitionGeneration, codexStartFailure(error))
      }
      if (attempt.acquisitionGeneration && !sessions.has(sessionId)) {
        attempt.exitProven = true
        attempt.exitError = error
        attempt.dispose?.()
        acquisitions.deleteIfCurrent(sessionId, attempt)
        deps.onEvent?.({
          type: 'ended',
          sessionId,
          fence: acquireInput.fence,
          acquisitionGeneration,
          reason: error.message,
          cause:
            attempt.cancelled && attempt.requestedClose !== false
              ? 'requested-close'
              : 'unexpected-exit',
          failure: codexAcquisitionExitFailure(error, attempt.cancelled),
          observedAt: deps.now?.() ?? Date.now()
        })
      }
      if (sessions.get(sessionId)?.connection === acquisition.connection) {
        attempt.exitProven = true
        attempt.exitError = error
      }
      handleCodexSessionExit({
        sessions,
        sessionId,
        connection: acquisition.connection,
        error,
        // A previously unproven Orca close still owns this exit.
        ...(exit?.expected ? { closedByOrca: true as const } : {}),
        ...(deps.logger ? { logger: deps.logger } : {}),
        prompts: acquisition.prompts,
        ...(deps.onEvent ? { onEvent: deps.onEvent } : {})
      })
    } finally {
      notificationRetries.clear(sessionId, acquisition.connection)
    }
  }
}

export function codexAcquisitionTransportClose(input: {
  attempt: CodexAcquisitionAttempt
  sessions: Map<string, CodexSession>
  sessionId: string
  deps: CodexStructuredSessionAdapterDeps
  notificationRetries: CodexStructuredNotificationRetry
  external: () => boolean
  onExternalClose: (error: Error) => void
}): NonNullable<CodexAppServerConnectionHandlers['onClose']> {
  const { attempt, sessions, sessionId, deps, notificationRetries } = input
  return (error) => {
    attempt.historyCatchUp?.abort(error)
    const { connection, prompts, appliedSettings } = attempt.window
    if (!input.external() || !connection) {
      return
    }
    const outcome = withLostProviderOutcome(error, { outcomeLost: true })
    input.onExternalClose(outcome)
    attempt.exitError = outcome
    appliedSettings.end()
    handleCodexSessionExit({
      sessions,
      sessionId,
      connection,
      prompts,
      error: outcome,
      ...(sessions.get(sessionId)?.orcaClose?.requested ? { closedByOrca: true } : {}),
      ...(deps.logger ? { logger: deps.logger } : {}),
      ...(deps.onEvent ? { onEvent: deps.onEvent } : {})
    })
    notificationRetries.clear(sessionId, connection)
  }
}
