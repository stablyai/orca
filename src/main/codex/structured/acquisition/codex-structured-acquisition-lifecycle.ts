import {
  agentSessionFailureFact,
  providerDiagnosticOf
} from '../../../../shared/agent-session/failures/agent-session-failure'
import { providerSpawnAbsent } from '../../../provider-process/provider-executable-missing'
import { providerOutcomeLost } from '../../../provider-process/provider-process-exit-status'
import { providerStartupFailureFact } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-failure-text'
import { cancelProcessAcquisition } from '@orca/process-host/cancel-process-acquisition'
import '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import {
  AgentSessionAcquisitionExitUnprovenError,
  AgentSessionAcquisitionRootExitObservedError
} from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-acquisition-errors'
import { isCodexAppServerHandshakeExitUnprovenError } from '../../app-server/codex-app-server-handshake-exit-proof'
import { CodexAcquisitionWindow } from '../acquisition/codex-structured-acquisition-window'
import { snapshotCodexCliFreshness } from '../launch/codex-launched-cli-freshness'
import type { StructuredAgentSessionAcquireInput } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { deliverCodexServerRequest } from '../session-lifecycle/codex-structured-provider-events'
import type { CodexStructuredSessionTeardown } from '../session-lifecycle/codex-structured-session-teardown'
import type { CodexStructuredNotificationRetry } from '../session-lifecycle/codex-structured-notification-retry'
import type {
  CodexAcquisitionAttempt,
  CodexAcquisitionRegistry,
  CodexSession,
  CodexStructuredSessionAdapterDeps
} from '../session-lifecycle/codex-structured-session-state'

export function createCodexAcquisitionAttempt(): CodexAcquisitionAttempt {
  let finish = (): void => {}
  const finished = new Promise<void>((resolve) => {
    finish = resolve
  })
  return {
    window: new CodexAcquisitionWindow(),
    freshness: snapshotCodexCliFreshness(),
    cancelled: false,
    exitProven: false,
    finished,
    finish
  }
}

export type CodexAcquireSessionInput = {
  input: StructuredAgentSessionAcquireInput
  deps: CodexStructuredSessionAdapterDeps
  sessions: Map<string, CodexSession>
  acquisitions: CodexAcquisitionRegistry
  notificationRetries: CodexStructuredNotificationRetry
  deliver: (
    acquisition: CodexAcquisitionAttempt['window'],
    sessionId: string,
    event: () => unknown,
    retainedBytes?: number
  ) => void
  handleServerRequest: (
    sessionId: string,
    request: Parameters<typeof deliverCodexServerRequest>[2]
  ) => void
  handleUnhandledFrame: (sessionId: string, kind: string, payload: unknown) => void
  forceCloseUnexpected: CodexStructuredSessionTeardown['forceCloseUnexpected']
  onCommandsInvalidated?: (sessionId: string) => void
}

export async function stopSupersededCodexAcquisition(input: {
  sessionId: string
  registry: CodexAcquisitionRegistry
  replacement: CodexAcquisitionAttempt
  previous: CodexAcquisitionAttempt | undefined
}): Promise<void> {
  try {
    if (!(await cancelCodexAcquisitionAttempt(input.previous))) {
      throw new AgentSessionAcquisitionExitUnprovenError(
        new Error(`codex acquisition for session ${input.sessionId} could not be stopped`)
      )
    }
  } catch (error) {
    if (input.previous) {
      input.registry.restoreIfCurrent(input.sessionId, input.replacement, input.previous)
    }
    throw error
  }
}

export async function closeFailedCodexAcquisition(input: {
  sessionId: string
  registry: CodexAcquisitionRegistry
  attempt: CodexAcquisitionAttempt
  cause: unknown
  dispose: () => void
}): Promise<never> {
  if (isCodexAppServerHandshakeExitUnprovenError(input.cause)) {
    input.attempt.window.connection = input.cause.connection
  }
  input.dispose()
  try {
    if (!(await input.registry.closeFailedAttempt(input.sessionId, input.attempt))) {
      throw new AgentSessionAcquisitionExitUnprovenError(input.cause)
    }
  } catch (cleanupError) {
    if (cleanupError instanceof AgentSessionAcquisitionExitUnprovenError) {
      throw cleanupError
    }
    throw new AgentSessionAcquisitionExitUnprovenError(
      new AggregateError([input.cause, cleanupError], 'codex acquisition cleanup failed')
    )
  }
  if (
    input.attempt.window.connection?.closeResult?.killDelivered &&
    input.attempt.window.connection.closeResult.root !== 'exited'
  ) {
    throw new AgentSessionAcquisitionRootExitObservedError(input.cause, 'kill-delivered')
  }
  throw input.cause
}

export async function cancelCodexAcquisitionAttempt(
  attempt: CodexAcquisitionAttempt | undefined,
  requestedClose = true
): Promise<boolean> {
  if (!attempt) {
    return true
  }
  const closed = await cancelProcessAcquisition({
    cancel: () => {
      attempt.historyCatchUp?.abort()
      attempt.cancelled = true
      attempt.requestedClose = requestedClose
    },
    connection: () => attempt.window.connection,
    exitProven: () => attempt.exitProven,
    finished: attempt.finished
  })
  if (closed) {
    attempt.exitProven = true
    attempt.dispose?.()
  }
  return closed
}

export function codexAcquisitionOutcomeLost(
  error: Error,
  connection?: { readonly relay?: { outcomeLost?: () => boolean } } | null
): { outcomeLost?: true } {
  return providerOutcomeLost(error) || connection?.relay?.outcomeLost?.()
    ? { outcomeLost: true as const }
    : {}
}

/** Lost transport outcomes cannot be attributed to the agent. */
export function codexAcquisitionExitFailure(error: Error, cancelled: boolean) {
  if (cancelled || providerOutcomeLost(error)) {
    return agentSessionFailureFact('hostFault')
  }
  return providerSpawnAbsent(error)
    ? providerStartupFailureFact(error)
    : agentSessionFailureFact('providerExited', { detail: providerDiagnosticOf(error) })
}
