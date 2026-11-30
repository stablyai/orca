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
  stopSupersededCodexAcquisition
} from './codex-structured-acquisition-lifecycle'
import { CodexSubagentExecutions } from '../background-work/codex-subagent-executions'
import { createCodexDispatchEchoes } from '../turns/codex-structured-dispatch-echo'
import { createCodexSessionJournalTranslator } from '../session-lifecycle/codex-structured-session-journal'
import { codexConnectionOpener, opensSharedCodexServer } from './codex-structured-connection-opener'
import { codexSpawnedProcessIdentity } from './codex-structured-owner-identity'
import { closeCodexPublishedSession } from '../session-lifecycle/codex-structured-session-close'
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
import {
  codexAcquisitionProcessExit,
  codexAcquisitionTransportClose
} from './codex-structured-acquisition-exit'
import { readCodexThreadId } from '../../app-server/codex-structured-thread-facts'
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
  let external = false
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
    externalUserMessages: () => external,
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
    external = launch.externalSocketPath !== undefined
    const isExternalThread = (params: unknown): boolean => {
      const threadId = readCodexThreadId(params)
      return (
        threadId !== null &&
        (threadId === primaryThreadId || subagentExecutions.find(threadId)?.registered === true)
      )
    }
    const onNotification = codexAcquisitionNotificationHandler({
      acquisition,
      sessionId,
      dispatchEchoes,
      primaryThreadId: () => primaryThreadId,
      notificationRetries,
      deliver: input.deliver,
      now: deps.now ?? Date.now
    })
    // Read at spawn: a Windows shared open can fall back to the chat's own server.
    sharedServer = () => opensSharedCodexServer(open)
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
          if (!external || isExternalThread(params)) {
            onNotification(method, params)
          }
        },
        onServerRequest: (request) => {
          if (external && !isExternalThread(request.params)) {
            return
          }
          input.deliver(
            acquisition,
            sessionId,
            () => input.handleServerRequest(sessionId, request),
            Buffer.byteLength(JSON.stringify(request), 'utf8')
          )
        },
        onUnhandledFrame: (kind, payload) =>
          input.deliver(
            acquisition,
            sessionId,
            () => input.handleUnhandledFrame(sessionId, kind, payload),
            Buffer.byteLength(JSON.stringify(payload ?? null), 'utf8')
          ),
        onSpawned: spawnIdentity.onSpawned,
        onClose: codexAcquisitionTransportClose({
          attempt,
          sessions,
          sessionId,
          deps,
          notificationRetries,
          external: () => external,
          onExternalClose: (error) => {
            exitedOnItsOwn = error
          }
        }),
        onExit: codexAcquisitionProcessExit({
          acquireInput,
          acquisitionGeneration,
          attempt,
          acquisitions,
          sessions,
          deps,
          notificationRetries,
          onUnexpectedExit: (error) => {
            exitedOnItsOwn ??= error
          }
        })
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
    const ownerProcess = external
      ? {
          hostId: acquireInput.identity.hostId,
          pid: process.pid,
          processStartTimeMs: null,
          spawnToken: acquireInput.spawnToken,
          transport: 'external' as const
        }
      : await spawnIdentity.read(connection.pid)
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
    return { process: ownerProcess, acquisitionGeneration, ...codexLaunchedAccountHome(launch) }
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
