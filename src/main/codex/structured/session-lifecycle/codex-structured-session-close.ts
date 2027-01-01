import { providerRelayRunOutlivesQuit } from '../../../provider-relay/app-provider-relays'
import { settleCodexRequestEndWaiters } from '../turns/codex-request-end-wait'
import {
  agentSessionFailureFact,
  providerDiagnosticOf
} from '#shared/agent-session/failures/agent-session-failure'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { CodexAppServerTimeoutError } from '../../app-server/codex-app-server-session'
import { CodexSharedServerLease } from '../../app-server/shared-servers/codex-shared-server-lease'
import { stopCodexDedicatedSubtree } from '../../app-server/shared-servers/codex-thread-subtree-stop'
import { closeProcessRegistry } from '@orca/process-host/close-process-registry'
import type {
  CodexAcquisitionRegistry,
  CodexSession,
  CodexStructuredSessionEvent
} from './codex-structured-session-state'
import { cancelCodexAcquisitionAttempt } from '../acquisition/codex-structured-acquisition-lifecycle'
import type { StructuredAgentSessionEndedEvent } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { providerOutcomeLost } from '../../../provider-process/provider-process-exit-status'

export function handleCodexSessionExit(input: {
  sessions: Map<string, CodexSession>
  sessionId: string
  connection: CodexAppServerConnection | null
  error: Error
  /** Includes root exits reported during or after an Orca close attempt. */
  closedByOrca?: true
  prompts?: CodexSession['prompts']
  onEvent?: (event: CodexStructuredSessionEvent) => void
  logger?: StructuredAgentSessionLogger
}): boolean {
  const session = input.sessions.get(input.sessionId)
  if (!session || session.connection !== input.connection || session.ended) {
    input.prompts?.clear()
    return false
  }
  session.exitObservedAt ??= Date.now()
  // Release waits even if terminal journal rows are refused.
  session.turnOpenWaits.releaseAll()
  const closeReason = (input.closedByOrca && session.orcaClose?.reason) || input.error
  const providerTimedOut =
    input.closedByOrca === true &&
    session.orcaClose?.requested === false &&
    session.orcaClose.reason instanceof CodexAppServerTimeoutError
  const event: StructuredAgentSessionEndedEvent = {
    type: 'ended',
    sessionId: input.sessionId,
    // Preserve the initiating close reason when its exit arrives.
    reason: closeReason.message,
    // Orca-initiated closes are host faults, except when retiring a timed-out Codex. No spawn
    // ENOENT reaches here: a session registers only after thread/start, so acquire owns it.
    failure:
      (input.closedByOrca && !providerTimedOut) || providerOutcomeLost(input.error)
        ? agentSessionFailureFact('hostFault')
        : agentSessionFailureFact('providerExited', { detail: providerDiagnosticOf(closeReason) }),
    cause: session.orcaClose?.requested ? 'requested-close' : 'unexpected-exit',
    ...(input.closedByOrca && input.connection?.closeResult
      ? {
          processExit: {
            root: input.connection.closeResult.root,
            workload: input.connection.closeResult.tree ?? 'unverifiable'
          }
        }
      : {}),
    ...(input.connection?.closeResult?.killDelivered &&
    input.connection.closeResult.root !== 'exited'
      ? { deathEvidenceKind: 'kill-delivered' as const }
      : {}),
    ...(providerOutcomeLost(input.error) || input.connection?.relay?.outcomeLost?.()
      ? { outcomeLost: true as const }
      : {}),
    fence: session.fence,
    acquisitionGeneration: session.acquisitionGeneration,
    observedAt: session.exitObservedAt
  } as const
  session.events?.observeExit?.(session.dispatchEchoes.heldSends(), session.exitObservedAt, event)
  // Refused terminal rows use host settlement fallback; the observed child exit remains proven.
  const admission = session.translator?.handle(event) ?? { accepted: true }
  // A quit's hand-off ends the session after its sink closed; the agent runs on, nothing was lost.
  if (
    !admission.accepted &&
    !providerRelayRunOutlivesQuit(input.connection?.relay ? 'relayed' : 'direct')
  ) {
    input.logger?.warn("Codex's final rows were refused; the host settles the turn instead", {
      scope: 'codex-exit-rows',
      sessionId: input.sessionId,
      reason: admission.reason
    })
  }
  session.ended = true
  settleCodexRequestEndWaiters(session)
  // Journal recovery settles sends that can no longer receive a provider echo.
  session.dispatchEchoes.clear()
  session.backgroundTasks.clear(event.processExit)
  session.backgroundTasks.publishChildWork()
  session.unbindReadingControl?.()
  input.onEvent?.(event)
  session.prompts.clear()
  session.translator?.dispose()
  return true
}

export async function closeCodexPublishedSession(
  sessions: Map<string, CodexSession>,
  sessionId: string,
  onEvent?: (event: CodexStructuredSessionEvent) => void,
  options?: {
    logger?: StructuredAgentSessionLogger
    requestedClose?: boolean
    expectedFence?: number
    expectedAcquisitionGeneration?: string
    unexpectedReason?: Error
  }
): Promise<boolean> {
  const session = sessions.get(sessionId)
  if (!session) {
    return true
  }
  if (
    (options?.expectedFence !== undefined && session.fence !== options.expectedFence) ||
    (options?.expectedAcquisitionGeneration !== undefined &&
      session.acquisitionGeneration !== options.expectedAcquisitionGeneration)
  ) {
    return false
  }
  if (session.ended && session.connection.closed) {
    sessions.delete(sessionId)
    return true
  }
  // Preserve unexpected-death settlement when sink failure forces a close.
  session.orcaClose ??= {
    requested: options?.requestedClose ?? true,
    reason: options?.unexpectedReason ?? new Error('codex session closed')
  }
  // Keep unproven closes indexed for a safe retry; unexpected shared-lease closes keep retrying
  // until pending starts or turns settle so the chat never stays wedged in closing.
  const exited =
    session.connection instanceof CodexSharedServerLease && options?.requestedClose === false
      ? await session.connection.fail(session.orcaClose.reason, true)
      : await session.connection.close()
  if (exited !== true) {
    return false
  }
  if (!session.ended) {
    handleCodexSessionExit({
      sessions,
      sessionId,
      connection: session.connection,
      error: session.orcaClose.reason,
      closedByOrca: true,
      prompts: session.prompts,
      ...(onEvent ? { onEvent } : {}),
      ...(options?.logger ? { logger: options.logger } : {})
    })
  }
  sessions.delete(sessionId)
  return true
}

export async function closeCodexSession(
  sessionId: string,
  sessions: Map<string, CodexSession>,
  acquisitions: CodexAcquisitionRegistry,
  onEvent?: (event: CodexStructuredSessionEvent) => void,
  logger?: StructuredAgentSessionLogger,
  requestedClose = true
): Promise<boolean> {
  const attempt = acquisitions.get(sessionId)
  const published = sessions.get(sessionId)
  if (attempt && published?.connection === attempt.window.connection) {
    attempt.historyCatchUp?.abort()
    attempt.cancelled = true
    attempt.requestedClose = requestedClose
    const closed = await closeCodexPublishedSession(sessions, sessionId, onEvent, {
      requestedClose,
      ...(logger ? { logger } : {})
    })
    if (closed) {
      acquisitions.deleteIfCurrent(sessionId, attempt)
    }
    return closed
  }
  if (!(await cancelCodexAcquisitionAttempt(attempt, requestedClose))) {
    return false
  }
  if (attempt) {
    acquisitions.deleteIfCurrent(sessionId, attempt)
  }
  return closeCodexPublishedSession(sessions, sessionId, onEvent, {
    requestedClose,
    ...(logger ? { logger } : {})
  })
}

export async function prepareCodexSessionDelete(
  session: CodexSession | undefined,
  rootThreadIds: readonly string[] | undefined,
  requestTimeoutMs: number | undefined
): Promise<void> {
  if (!session || session.ended || session.connection.closed) {
    return
  }
  const roots = [
    ...new Set([session.threadId, ...(rootThreadIds ?? [])].filter((id) => id.length > 0))
  ]
  if (session.connection instanceof CodexSharedServerLease) {
    for (const threadId of roots) {
      if (!session.connection.threads.has(threadId) && !session.connection.heldByOther(threadId)) {
        session.connection.claim(threadId, false, true)
      }
    }
    return
  }
  // Interrupt or unsubscribe can remove a command's shell before stdin closes.
  await session.connection.captureBeforeDelete?.()
  await stopCodexDedicatedSubtree({
    connection: session.connection,
    rootThreadIds: roots,
    timeoutMs: Math.min(requestTimeoutMs ?? 5_000, 5_000)
  })
}

export async function closeAllCodexSessions(
  sessions: Map<string, CodexSession>,
  acquisitions: CodexAcquisitionRegistry,
  close: (sessionId: string) => Promise<boolean>
): Promise<void> {
  acquisitions.close()
  await closeProcessRegistry({
    attempts: 3,
    hasEntries: () => sessions.size > 0 || acquisitions.size > 0,
    entryIds: () => new Set([...sessions.keys(), ...acquisitions.sessionIds()]),
    closeEntry: close,
    failureMessage: 'codex structured session shutdown could not prove every child stopped'
  })
}
