import { agentSessionAccountHomePath } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionAccountKind } from '../../../../shared/agent-session/failures/agent-session-availability'
import * as accounts from '../launch/codex-structured-launch-account'
import {
  CODEX_STRUCTURED_HANDLE_NAMESPACE,
  isAgentSessionProviderHandleInNamespace
} from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type * as Adapter from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import * as acqLifecycle from './codex-structured-acquisition-lifecycle'
import { CodexSubagentExecutions } from '../background-work/codex-subagent-executions'
import { createCodexDispatchEchoes } from '../turns/codex-structured-dispatch-echo'
import { createCodexSessionJournalTranslator } from '../session-lifecycle/codex-structured-session-journal'
import type { CodexJournalTranslator } from '../journal/codex-structured-journal-contracts'
import * as connOpener from './codex-structured-connection-opener'
import { codexSpawnedProcessIdentity } from './codex-structured-owner-identity'
import * as sessionClose from '../session-lifecycle/codex-structured-session-close'
import { openCodexStructuredSession } from '../session-lifecycle/codex-structured-session-start'
import * as sessionState from '../session-lifecycle/codex-structured-session-state'
import type { CodexStructuredSessionTeardown } from '../session-lifecycle/codex-structured-session-teardown'
import type { CodexStructuredNotificationRetry } from '../session-lifecycle/codex-structured-notification-retry'
import type { deliverCodexServerRequest } from '../session-lifecycle/codex-structured-provider-events'
import { codexAcquisitionNotificationHandler } from './codex-structured-acquisition-notification'
import * as startupOutcome from '../../app-server/codex-startup-outcome'
import { readCodexThreadId } from '../../app-server/codex-structured-thread-facts'
import { providerRelayHandedOffAtQuit } from '../../../provider-relay/app-provider-relays'
import { codexEchoedSend } from '../journal/codex-structured-journal-translation-turns'
import * as authRetirement from '../launch/codex-auth-retirement'

export async function acquireCodexStructuredSession(input: {
  input: Adapter.StructuredAgentSessionAcquireInput
  deps: sessionState.CodexStructuredSessionAdapterDeps
  sessions: Map<string, sessionState.CodexSession>
  acquisitions: sessionState.CodexAcquisitionRegistry
  notificationRetries: CodexStructuredNotificationRetry
  deliver: (
    acquisition: sessionState.CodexAcquisitionAttempt['window'],
    sessionId: string,
    event: () => unknown,
    retainedBytes?: number,
    onRetire?: () => void
  ) => void
  handleServerRequest: (
    sessionId: string,
    request: Parameters<typeof deliverCodexServerRequest>[2]
  ) => void
  handleUnhandledFrame: (sessionId: string, kind: string, payload: unknown) => void
  forceCloseUnexpected: CodexStructuredSessionTeardown['forceCloseUnexpected']
}): Promise<Adapter.AgentSessionAcquisition & accounts.NamedCheck> {
  const { input: acquireInput, deps, sessions, acquisitions, notificationRetries } = input
  const sessionId = acquireInput.identity.sessionId
  const { previousAttempt, attempt } = acquisitions.start(sessionId)
  const start = {
    startedFor: acquireInput.startedFor,
    passive: acquireInput.startedFor === undefined && acquireInput.passiveRelayRebind === true,
    current: () => !attempt.cancelled && !acquireInput.signal?.aborted
  }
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
  const acquisitionGeneration = sessionState.mintCodexAcquisitionGeneration(deps)
  acquisitions.endings.admit(sessionId, acquisitionGeneration)
  // Codex ending on its own before acquire returns; acquire fails with it, not a generic error.
  let exitedOnItsOwn: Error | undefined
  const translator = createCodexSessionJournalTranslator({
    sink: acquireInput.events,
    account: () => account,
    session: () => sessions.get(sessionId),
    localClock:
      acquireInput.launch?.location.executionHostId === 'local' &&
      acquireInput.launch.location.wslDistro === null,
    sessionId,
    acquisitionId: acquisitionGeneration,
    deps,
    primaryThreadId: () => primaryThreadId,
    dispatchEchoes,
    subagentExecutions,
    prompts: acquisition.prompts,
    connection: () => acquisition.connection,
    onAuthFailure: () =>
      authRetirement.noteCodexAcquisitionAuthFailure(sessions, sessionId, acquisition)
  })
  let launchHome: Awaited<ReturnType<typeof accounts.codexAcquireReplayAccount>> | undefined
  let sharedServer = (): boolean => false
  const spawnIdentity = codexSpawnedProcessIdentity(acquireInput, deps, () => sharedServer())
  try {
    await acqLifecycle.stopSupersededCodexAcquisition({
      sessionId,
      registry: acquisitions,
      replacement: attempt,
      previous: previousAttempt
    })
    acquisitions.assertCurrent(sessionId, attempt)
    if (
      !(await sessionClose.closeCodexPublishedSession(
        sessions,
        sessionId,
        deps.onEvent,
        deps.logger ? { logger: deps.logger } : {}
      ))
    ) {
      throw new Error(`codex app-server for session ${sessionId} could not be stopped`)
    }
    acquisitions.assertCurrent(sessionId, attempt)
    const launch = await connOpener.prepareCodexConnectionLaunch(
      deps.resolveLaunch,
      acquireInput,
      start
    )
    acquisitions.assertCurrent(sessionId, attempt)
    launchHome = await accounts.codexAcquireReplayAccount(launch, acquireInput)
    acquisitions.assertCurrent(sessionId, attempt)
    authRetirement.recordCodexAttemptAuthLaunch(attempt, launch.codexHome)
    const startup = { attempt, signal: acquireInput.signal, start }
    const open = connOpener.codexConnectionOpener(deps, sessionId, launch, startup)
    // Read at spawn: a Windows shared open can fall back to the chat's own server.
    sharedServer = () => connOpener.opensSharedCodexServer(open)
    const retire = codexStartupRetire(translator, sessionId, () => primaryThreadId)
    const connection = await open(
      {
        command: launch.command,
        args: launch.args,
        cwd: launch.cwd,
        ...(launch.env ? { env: launch.env } : {}),
        ...(launch.envToDelete ? { envToDelete: launch.envToDelete } : {})
      },
      {
        onNotification: codexAcquisitionNotificationHandler({
          acquisition,
          sessionId,
          dispatchEchoes,
          primaryThreadId: () => primaryThreadId,
          notificationRetries,
          deliver: input.deliver,
          ...(retire.notification ? { retire: retire.notification } : {}),
          now: deps.now ?? Date.now
        }),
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
            Buffer.byteLength(JSON.stringify(payload ?? null), 'utf8'),
            retire.unhandledFrame?.(kind, payload)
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
                startupOutcome.codexStartFailure(error)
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
                failure: acqLifecycle.codexAcquisitionExitFailure(error, attempt.cancelled),
                ...acqLifecycle.codexAcquisitionOutcomeLost(error, acquisition.connection),
                observedAt: deps.now?.() ?? Date.now()
              })
            }
            if (sessions.get(sessionId)?.connection === acquisition.connection) {
              attempt.exitProven = true
              attempt.exitError = error
            }
            sessionClose.handleCodexSessionExit({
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
    if (connection.relay?.relayId) {
      acquisition.prompts.useRelayFence(connection.relay.relayId)
    }
    if (connection.pauseReading && connection.resumeReading) {
      unbindReadingControl = acquireInput.events?.bindReadingControl?.(
        notificationRetries.readingControl(sessionId, connection)
      )
    }
    acquisitions.assertCurrent(sessionId, attempt)
    const process = await spawnIdentity.read(connection.pid)
    // Only the journal translator captures an app's view, and a read-only thread runs no MCP servers.
    const mcpApps = translator !== null && !launch.readOnly
    const named = acquireInput.targetAccount
      ? await connOpener.initializeNamedCodexLaunch(connection, launch.cwd, mcpApps, acquireInput)
      : undefined
    acquisitions.assertCurrent(sessionId, attempt)
    if (connection.closed && exitedOnItsOwn) {
      throw exitedOnItsOwn
    }
    sessionState.assertCodexConnectionOpen(connection, sessionId)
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
      // Handed-off relays keep running in the daemon, which replays their unread lines on reopen.
      if (connection.relay?.handedOff?.() === true || providerRelayHandedOffAtQuit(sessionId)) {
        acquisition.drain()
      } else if (acquisition.retire()) {
        translator?.flush()
      }
      translator?.dispose()
    }
    const launchAccount = accounts.codexRunAccount(launch, connection)
    if (launchAccount.kind === 'kept') {
      authRetirement.resetKeptCodexAttemptAuth(attempt)
    }
    attempt.open = (openInput) => {
      const codexHome =
        launchAccount.kind === 'kept'
          ? agentSessionAccountHomePath(openInput.accountHome ?? null)
          : launch.codexHome
      account = codexHome ? deps.resolveAccountKind?.(codexHome) : undefined
      return openCodexStructuredSession(
        {
          named,
          mcpApps,
          input: acquireInput,
          deps,
          launch: { ...launch, codexHome },
          account,
          sessions,
          acquisitions,
          attempt,
          connection,
          sharedServer: sharedServer(),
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
    }
    const acquired = { process, acquisitionGeneration, launchAccount }
    return launch.checkNamed ? { ...acquired, checkNamed: launch.checkNamed } : acquired
  } catch (error) {
    const failure = startupOutcome.codexUnsentAcquireFailure(error, launchHome)
    acquisitions.endings.retire(sessionId, acquisitionGeneration)
    if (sessions.get(sessionId)?.connection !== acquisition.connection) {
      return await acqLifecycle.closeFailedCodexAcquisition({
        sessionId,
        registry: acquisitions,
        attempt,
        cause: failure,
        dispose: () => {
          unbindReadingControl?.()
          translator?.dispose()
        }
      })
    }
    acquisitions.deleteIfCurrent(sessionId, attempt)
    throw failure
  } finally {
    attempt.finish()
  }
}

function codexStartupRetire(
  translator: CodexJournalTranslator | null,
  sessionId: string,
  primaryThreadId: () => string | null
) {
  if (!translator) {
    return {}
  }
  const threadIdOf = (value: unknown): string => readCodexThreadId(value) ?? primaryThreadId() ?? ''
  return {
    notification: (event: {
      method: string
      params: unknown
      observedAt?: number
      dispatchSequenceAtReceipt?: number
    }) =>
      translator.handle({
        type: 'notification',
        sessionId,
        threadId: threadIdOf(event.params),
        ...event
      }),
    unhandledFrame: (kind: string, payload: unknown) => () =>
      translator.handle({
        type: 'provider-frame',
        sessionId,
        threadId: threadIdOf(payload),
        kind,
        payload
      })
  }
}
