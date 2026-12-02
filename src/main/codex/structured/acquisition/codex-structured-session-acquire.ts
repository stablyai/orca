import type { AgentSessionAccountKind } from '../../../../shared/agent-session/failures/agent-session-availability'
import { codexLaunchedAccountHome } from '../launch/codex-structured-launch-resolution'
import {
  CODEX_STRUCTURED_HANDLE_NAMESPACE,
  isAgentSessionProviderHandleInNamespace
} from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type {
  AgentSessionAcquisition,
  StructuredAgentSessionAcquireInput
} from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { launchPreparationFailure } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import {
  closeFailedCodexAcquisition,
  codexAcquisitionExitFailure,
  stopSupersededCodexAcquisition
} from './codex-structured-acquisition-lifecycle'
import { CodexSubagentExecutions } from '../background-work/codex-subagent-executions'
import { createCodexDispatchEchoes } from '../turns/codex-structured-dispatch-echo'
import { createCodexSessionJournalTranslator } from '../session-lifecycle/codex-structured-session-journal'
import { codexConnectionOpener, opensSharedCodexServer } from './codex-structured-connection-opener'
import { codexSpawnedProcessIdentity } from './codex-structured-owner-identity'
import {
  closeCodexPublishedSession,
  handleCodexSessionExit
} from '../session-lifecycle/codex-structured-session-close'
import { openCodexStructuredSession } from '../session-lifecycle/codex-structured-session-start'
import {
  assertCodexConnectionOpen,
  mintCodexAcquisitionGeneration,
  type CodexAcquisitionRegistry,
  type CodexAcquisitionAttempt,
  type CodexSession,
  type CodexStructuredSessionAdapterDeps
} from '../session-lifecycle/codex-structured-session-state'
import type { CodexStructuredSessionTeardown } from '../session-lifecycle/codex-structured-session-teardown'
import type { CodexStructuredNotificationRetry } from '../session-lifecycle/codex-structured-notification-retry'
import type { deliverCodexServerRequest } from '../session-lifecycle/codex-structured-provider-events'
import { codexAcquisitionNotificationHandler } from './codex-structured-acquisition-notification'
import { CODEX_ACCOUNT_RATE_LIMITS_UPDATED } from '../../../rate-limits/providers/codex/codex-rate-limit-window-classification'
import { codexStartFailure } from '../../app-server/codex-startup-outcome'
import { codexEchoedSend } from '../journal/codex-structured-journal-translation-turns'

export async function acquireCodexStructuredSession(input: {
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
}): Promise<AgentSessionAcquisition> {
  const { input: acquireInput, deps, sessions, acquisitions, notificationRetries } = input
  const sessionId = acquireInput.identity.sessionId
  const { previousAttempt, attempt } = acquisitions.start(sessionId)
  const acquisition = attempt.window
  let unbindReadingControl: (() => void) | undefined
  const provenHandle = acquireInput.identity.providerHandle
  let primaryThreadId =
    provenHandle &&
    isAgentSessionProviderHandleInNamespace(provenHandle, CODEX_STRUCTURED_HANDLE_NAMESPACE)
      ? provenHandle.nativeId
      : null
  const subagentExecutions = new CodexSubagentExecutions()
  const dispatchEchoes = createCodexDispatchEchoes(
    () => deps.onHeldSendsChanged?.({ sessionId }),
    (clientMessageId, providerIdentity) =>
      deps.onDispatchSettledLate?.(
        codexEchoedSend(sessionId, clientMessageId, providerIdentity, dispatchEchoes)
      )
  )
  let account: AgentSessionAccountKind | undefined
  // Frame row identities include this generation.
  const acquisitionGeneration = mintCodexAcquisitionGeneration(deps)
  acquisitions.endings.admit(sessionId, acquisitionGeneration)
  // Codex ending on its own before acquire returns; acquire fails with it, not a generic error.
  let exitedOnItsOwn: Error | undefined
  const translator = createCodexSessionJournalTranslator({
    sink: acquireInput.events,
    account: () => account,
    localClock:
      acquireInput.launch?.location.executionHostId === 'local' &&
      acquireInput.launch.location.wslDistro === null,
    sessionId,
    acquisitionId: acquisitionGeneration,
    deps,
    primaryThreadId: () => primaryThreadId,
    dispatchEchoes,
    subagentExecutions,
    prompts: acquisition.prompts
  })
  let sharedServer = (): boolean => false
  const spawnIdentity = codexSpawnedProcessIdentity(acquireInput, deps, () => sharedServer())
  try {
    await stopSupersededCodexAcquisition({
      sessionId,
      registry: acquisitions,
      replacement: attempt,
      previous: previousAttempt
    })
    acquisitions.assertCurrent(sessionId, attempt)
    if (
      !(await closeCodexPublishedSession(
        sessions,
        sessionId,
        deps.onEvent,
        deps.logger ? { logger: deps.logger } : {}
      ))
    ) {
      throw new Error(`codex app-server for session ${sessionId} could not be stopped`)
    }
    acquisitions.assertCurrent(sessionId, attempt)
    const resolvedLaunch = await deps
      .resolveLaunch({
        identity: acquireInput.identity,
        spawnToken: acquireInput.spawnToken,
        ...(acquireInput.permissionMode ? { permissionMode: acquireInput.permissionMode } : {})
      })
      .catch((error: unknown) => {
        throw launchPreparationFailure(error)
      })
    const { model: _savedNextModel, ...launchSettings } = resolvedLaunch
    const launch =
      acquireInput.options === undefined
        ? resolvedLaunch
        : {
            ...launchSettings,
            ...(acquireInput.options.model ? { model: acquireInput.options.model } : {})
          }
    acquisitions.assertCurrent(sessionId, attempt)
    account = launch.codexHome ? deps.resolveAccountKind?.(launch.codexHome) : undefined
    const startup = { attempt, signal: acquireInput.signal }
    const open = codexConnectionOpener(deps, sessionId, launch, startup)
    // Read at spawn: a Windows shared open can fall back to the chat's own server.
    sharedServer = () => opensSharedCodexServer(open)
    const onNotification = codexAcquisitionNotificationHandler({
      acquisition,
      sessionId,
      dispatchEchoes,
      primaryThreadId: () => primaryThreadId,
      notificationRetries,
      deliver: input.deliver,
      now: deps.now ?? Date.now
    })
    const usageHome =
      acquireInput.launch?.location.executionHostId === 'local' &&
      acquireInput.launch.location.wslDistro === null &&
      !launch.customCommand &&
      !launch.env?.CODEX_API_KEY?.trim() &&
      !launch.env?.OPENAI_API_KEY?.trim() &&
      !launch.env?.OPENAI_BASE_URL?.trim()
        ? launch.codexHome
        : undefined
    const connection = await open(
      {
        command: launch.command,
        args: launch.args,
        cwd: launch.cwd,
        ...(launch.env ? { env: launch.env } : {}),
        ...(launch.envToDelete ? { envToDelete: launch.envToDelete } : {})
      },
      {
        onNotification: (method, params) => {
          if (
            usageHome &&
            !attempt.cancelled &&
            method === CODEX_ACCOUNT_RATE_LIMITS_UPDATED &&
            typeof params === 'object' &&
            params !== null
          ) {
            deps.onAccountRateLimits?.(usageHome, params)
          }
          onNotification(method, params)
        },
        onServerRequest: (request) =>
          input.deliver(
            acquisition,
            sessionId,
            () => input.handleServerRequest(sessionId, request),
            Buffer.byteLength(JSON.stringify(request), 'utf8')
          ),
        onUnhandledFrame: (kind, payload) =>
          input.deliver(
            acquisition,
            sessionId,
            () => input.handleUnhandledFrame(sessionId, kind, payload),
            Buffer.byteLength(JSON.stringify(payload ?? null), 'utf8')
          ),
        onSpawned: spawnIdentity.onSpawned,
        onClose: (error) => attempt.historyCatchUp?.abort(error),
        onExit: (error, exit) => {
          attempt.historyCatchUp?.abort()
          acquisition.appliedSettings.end()
          try {
            // Orca's own close or cancel ends no start; Codex ending on its own does, from the
            // moment its process is seen, before spawn bookkeeping finishes.
            if (!exit?.expected && !attempt.cancelled) {
              exitedOnItsOwn ??= error
              acquireInput.events?.observeRootExit?.()
              acquisitions.endings.record(
                sessionId,
                acquisitionGeneration,
                codexStartFailure(error)
              )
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
    )
    acquisition.connection = connection
    if (connection.pauseReading && connection.resumeReading) {
      unbindReadingControl = acquireInput.events?.bindReadingControl?.({
        pauseReading: connection.pauseReading,
        resumeReading: () => {
          connection.resumeReading?.()
          notificationRetries.retry(sessionId, connection)
        }
      })
    }
    acquisitions.assertCurrent(sessionId, attempt)
    const process = await spawnIdentity.read(connection.pid)
    acquisitions.assertCurrent(sessionId, attempt)
    if (connection.closed && exitedOnItsOwn) {
      throw exitedOnItsOwn
    }
    assertCodexConnectionOpen(connection, sessionId)
    attempt.acquisitionGeneration = acquisitionGeneration
    let disposed = false
    attempt.dispose = () => {
      if (disposed) {
        return
      }
      attempt.historyCatchUp?.abort()
      disposed = true
      unbindReadingControl?.()
      acquisition.prompts.clear()
      acquisition.drain()
      translator?.dispose()
    }
    attempt.open = (openInput) =>
      openCodexStructuredSession(
        {
          input: acquireInput,
          deps,
          launch,
          account,
          sessions,
          acquisitions,
          attempt,
          connection,
          translator,
          dispatchEchoes,
          subagentExecutions,
          setPrimaryThreadId: (threadId) => {
            primaryThreadId = threadId
          },
          forceCloseUnexpected: input.forceCloseUnexpected,
          ...(unbindReadingControl ? { unbindReadingControl } : {})
        },
        openInput
      )
    return { process, acquisitionGeneration, ...codexLaunchedAccountHome(launch) }
  } catch (error) {
    acquisitions.endings.retire(sessionId, acquisitionGeneration)
    if (sessions.get(sessionId)?.connection !== acquisition.connection) {
      return await closeFailedCodexAcquisition({
        sessionId,
        registry: acquisitions,
        attempt,
        cause: error,
        dispose: () => {
          unbindReadingControl?.()
          translator?.dispose()
        }
      })
    }
    acquisitions.deleteIfCurrent(sessionId, attempt)
    throw error
  } finally {
    attempt.finish()
  }
}
