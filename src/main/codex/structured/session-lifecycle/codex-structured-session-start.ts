import { DEFAULT_CODEX_REQUEST_TIMEOUT_MS } from '../../app-server/codex-app-server-connection'
import {
  restateKeptCodexBackgroundWork,
  settleKeptCodexHelperTurns
} from '../threads/codex-kept-turn-ordinals'
import { openKeptCodexState, type KeptCodexSnapshot } from '../threads/codex-kept-snapshot'
import { withStructuredHistoryInvocation } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-invocation'
import type { AgentSessionAccountKind } from '../../../../shared/agent-session/failures/agent-session-availability'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../shared/concurrency/abort-signal-reason'
import type { StructuredAgentSessionAcquireInput } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type {
  StructuredAgentSessionProviderOpenInput,
  StructuredAgentSessionProviderOpenResult
} from '../../../native-chat/agent-session-wire/startup/structured-agent-session-provider-open-contract'
import { initializeCodexAppServerConnection } from '../../app-server/codex-app-server-handshake'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import {
  CodexBackgroundTaskTracker,
  codexChildWorkSink
} from '../background-work/codex-background-task-tracker'
import type { CodexSubagentExecutions } from '../background-work/codex-subagent-executions'
import type { CodexDispatchEchoes } from '../turns/codex-structured-dispatch-echo'
import type { CodexJournalTranslator } from '../journal/codex-structured-journal-contracts'
import { codexProviderHandleLink } from '../acquisition/codex-structured-owner-identity'
import { openCodexThread } from '../threads/codex-structured-thread-open'
import {
  installCodexBotInstructions,
  codexInstructionFailure
} from '../threads/codex-bot-instruction-installation'
import { catchUpCodexThread } from '../threads/codex-structured-thread-catch-up'
import { withCodexSkillRootsThreadConfig } from '../launch/codex-structured-skill-roots'
import { codexReadOnlyMcpOff } from '../prompts/codex-structured-read-only'
import { NATIVE_CHAT_SCRATCH_DIR_ENV } from '../../../native-chat/conversation-files/native-chat-visuals-delivery'
import {
  restoredCodexSessionOptions,
  reportedCodexSessionOptions
} from '../catalog/codex-structured-session-options'
import { CodexSkillReport } from '../catalog/codex-structured-skill-report'
import { codexMessageInputOptions } from '../../../../shared/agent-session/options/codex-message-compiler'
import { codexAcquireCatalogAccess } from '../catalog/codex-structured-acquire-catalog'
import {
  CODEX_DEFAULT_SERVICE_TIER,
  reportedCodexThreadOptions
} from '../catalog/codex-structured-service-tier'
import { readCodexConfiguredLaunchDefaults } from '../launch/codex-configured-launch-defaults'
import {
  assertCodexConnectionOpen,
  codexSessionLifecycle,
  type CodexAcquisitionRegistry,
  type CodexAcquisitionAttempt,
  type CodexSession,
  type CodexStructuredLaunch,
  type CodexStructuredSessionAdapterDeps
} from './codex-structured-session-state'
import type { CodexStructuredSessionTeardown } from './codex-structured-session-teardown'

type CodexOpenContext = {
  input: StructuredAgentSessionAcquireInput
  deps: CodexStructuredSessionAdapterDeps
  launch: CodexStructuredLaunch
  account: AgentSessionAccountKind | undefined
  sessions: Map<string, CodexSession>
  acquisitions: CodexAcquisitionRegistry
  attempt: CodexAcquisitionAttempt
  connection: CodexAppServerConnection
  translator: CodexJournalTranslator | null
  dispatchEchoes: CodexDispatchEchoes
  subagentExecutions: CodexSubagentExecutions
  setPrimaryThreadId: (threadId: string) => void
  forceCloseUnexpected: CodexStructuredSessionTeardown['forceCloseUnexpected']
  unbindReadingControl?: () => void
}

/** The host owns the open promise and closes the spawned child if this rejects. */
export async function openCodexStructuredSession(
  start: CodexOpenContext,
  openInput: StructuredAgentSessionProviderOpenInput
): Promise<StructuredAgentSessionProviderOpenResult> {
  const { input, deps, launch, sessions, acquisitions, attempt, connection, translator } = start
  const sessionId = input.identity.sessionId
  const generation = attempt.acquisitionGeneration
  if (
    generation === undefined ||
    openInput.sessionId !== sessionId ||
    openInput.fence !== input.fence ||
    openInput.acquisitionGeneration !== generation
  ) {
    throw new Error('codex open does not match the spawned child')
  }
  const current = (): void => {
    throwIfSignalAborted(openInput.signal)
    if (attempt.exitError) {
      throw attempt.exitError
    }
    acquisitions.assertCurrent(sessionId, attempt)
    assertCodexConnectionOpen(connection, sessionId)
  }
  current()
  const initialized = await waitForPromiseWithSignal(
    initializeCodexAppServerConnection(connection, null),
    openInput.signal
  )
  current()
  // A read-only thread opens only with every MCP server its config has turned off.
  const mcpOff = launch.readOnly
    ? await waitForPromiseWithSignal(codexReadOnlyMcpOff(connection, launch.cwd), openInput.signal)
    : null
  current()
  const threadLaunch = await waitForPromiseWithSignal(
    withCodexSkillRootsThreadConfig(
      connection,
      mcpOff ? { ...launch, threadConfig: { ...launch.threadConfig, ...mcpOff } } : launch,
      {
        sessionId,
        ...(deps.logger ? { logger: deps.logger } : {})
      }
    ),
    openInput.signal
  )
  current()
  const commandEnv = {
    ...launch.commandEnv,
    ...(launch.visuals ? { [NATIVE_CHAT_SCRATCH_DIR_ENV]: launch.visuals.folder } : {})
  }
  const opened = await waitForPromiseWithSignal(
    openCodexThread(
      connection,
      {
        ...threadLaunch,
        commandEnv,
        ...(launch.resumeThreadId !== null && !launch.instructionInstallation
          ? { developerInstructions: undefined }
          : {})
      },
      // Long rollout/MCP setup relies on the host ceiling and cancellation unless a timeout is supplied.
      deps.requestTimeoutMs ?? null,
      openInput.signal
    ),
    openInput.signal
  )
  current()
  start.setPrimaryThreadId(opened.threadId)
  if (
    launch.instructionInstallation &&
    launch.resumeThreadId !== null &&
    !opened.supersededThreadId &&
    !/\/0\.167\.1(?:\s|$)/.test(initialized.userAgent ?? '')
  ) {
    throw codexInstructionFailure('unknown')
  }
  const link = codexProviderHandleLink({
    threadId: opened.threadId,
    ...(opened.supersededThreadId
      ? { resumed: false, supersedesThreadId: opened.supersededThreadId }
      : { resumed: launch.resumeThreadId !== null }),
    fence: input.fence,
    linkId: deps.mintLinkId?.(),
    observedAt: deps.now?.() ?? Date.now()
  })
  current()
  attempt.window.appliedSettings.observe(opened)
  const returnedTurns = Array.isArray(opened.thread?.turns) ? opened.thread.turns : []
  // A kept app-server's output since the last ack is replayed in order instead of history catch-up.
  const keptRunning = connection.relay?.reattached === true
  // A kept run on a shared server replays nothing: it catches up from history, then reads its
  // running state (numbering, commands, helpers) as a replayed one does.
  const rebuilt = connection.relay?.rebuilt === true
  const priorPolicy = launch.instructionInstallation?.store.getRecord(sessionId)?.instructionPolicy
  if (priorPolicy) {
    translator?.hideInstructionItem(priorPolicy.operationId)
  }
  let historyUnchanged = false
  if (
    !keptRunning &&
    translator &&
    input.events &&
    (returnedTurns.length > 0 || (launch.resumeThreadId !== null && !opened.supersededThreadId))
  ) {
    const sink = input.events
    historyUnchanged = await waitForPromiseWithSignal(
      withStructuredHistoryInvocation(attempt, openInput.signal, (signal) =>
        catchUpCodexThread({
          connection,
          threadId: opened.threadId,
          sessionId,
          sink,
          returnedTurns,
          paginate: opened.historyMode === 'paginated' || returnedTurns.length === 0,
          liveTurns: rebuilt,
          subagentExecutions: start.subagentExecutions,
          onReceipt: (clientMessageId, providerIdentity) =>
            deps.onDispatchSettledLate?.({ sessionId, clientMessageId, providerIdentity }),
          signal,
          assertCurrent: current,
          ...(deps.requestTimeoutMs !== undefined ? { timeoutMs: deps.requestTimeoutMs } : {}),
          ...(deps.logger ? { logger: deps.logger } : {})
        })
      ),
      openInput.signal
    )
    current()
  }
  // The agent's own state first; the replay released after it only fills in content.
  const kept: KeptCodexSnapshot =
    (keptRunning || rebuilt) && translator
      ? await waitForPromiseWithSignal(
          openKeptCodexState({
            connection,
            translator,
            chatKey: sessionId,
            threadId: opened.threadId,
            journal: input.events?.journalHistory?.() ?? null,
            timeoutMs: deps.requestTimeoutMs ?? DEFAULT_CODEX_REQUEST_TIMEOUT_MS,
            onError: (threadId, error) =>
              deps.logger?.warn('reading a kept thread at reattach failed', {
                scope: 'codex-kept-snapshot',
                sessionId,
                threadId,
                error
              })
          }),
          openInput.signal
        )
      : { turns: [], spawns: [] }
  current()
  const keptTurns = kept.turns
  const installed = launch.instructionInstallation
    ? await installCodexBotInstructions({
        installation: launch.instructionInstallation,
        hideItem: (id) => translator?.hideInstructionItem(id),
        connection,
        sessionId,
        nativeId: opened.threadId,
        generation,
        anchor: link.linkId,
        fence: input.fence,
        historyUnchanged,
        fresh: launch.resumeThreadId === null || opened.supersededThreadId !== undefined,
        signal: openInput.signal,
        assertCurrent: current
      })
    : undefined
  current()
  const configured =
    opened.serviceTier === undefined
      ? await waitForPromiseWithSignal(
          readCodexConfiguredLaunchDefaults(connection, deps.requestTimeoutMs, launch.cwd),
          openInput.signal
        )
      : null
  current()
  const serviceTier =
    opened.serviceTier === undefined
      ? configured
        ? (configured.serviceTier ?? CODEX_DEFAULT_SERVICE_TIER)
        : undefined
      : (opened.serviceTier ?? CODEX_DEFAULT_SERVICE_TIER)
  const catalogAccess = codexAcquireCatalogAccess(deps, launch, sessionId)
  const session: CodexSession = {
    ...(launch.readOnly ? { readOnly: launch.readOnly } : {}),
    events: input.events,
    account: start.account,
    codexHome: launch.codexHome,
    connection,
    ...codexSessionLifecycle(input.fence, generation),
    threadId: opened.threadId,
    historyMode: opened.historyMode,
    permissions: {
      acquiredMode: input.permissionMode ?? 'ask',
      ...(opened.sandbox ? { acquiredSandbox: opened.sandbox } : {}),
      launchSandboxIntact: true,
      cwd: launch.cwd,
      ...(launch.visuals ? { visualsFolder: launch.visuals.folder } : {})
    },
    // A kept turn still running is Stop's to interrupt, as when it started live.
    activeTurnIds: new Set(
      keptTurns.flatMap((turn) =>
        turn.threadId === opened.threadId && turn.status === 'inProgress' ? [turn.turnId] : []
      )
    ),
    abortedTurnIds: new Set(),
    prompts: attempt.window.prompts,
    options: restoredCodexSessionOptions(input.options),
    reportedOptions: reportedCodexThreadOptions(opened),
    nativeDefaults: serviceTier ? { serviceTier } : {},
    appliedTurnOptions: {
      ...(opened.model ? { model: opened.model } : {}),
      ...(opened.effort ? { effort: opened.effort } : {}),
      ...(serviceTier ? { serviceTier } : {})
    },
    appliedTurnInputOptions: codexMessageInputOptions(input.options ?? {}, {
      serviceTier: CODEX_DEFAULT_SERVICE_TIER,
      interactionMode: 'default'
    }),
    appliedSettings: attempt.window.appliedSettings,
    ...(catalogAccess ? { catalogAccess } : {}),
    dispatchEchoes: start.dispatchEchoes,
    translator,
    backgroundTasks: new CodexBackgroundTaskTracker(
      opened.threadId,
      start.subagentExecutions,
      codexChildWorkSink(sessionId, deps, input.events)
    ),
    forceCloseUnexpected: (reason) =>
      start.forceCloseUnexpected(sessionId, input.fence, generation, reason),
    ...(start.unbindReadingControl ? { unbindReadingControl: start.unbindReadingControl } : {})
  }
  current()
  sessions.set(sessionId, session)
  for (const event of attempt.window.drain()) {
    event()
  }
  restateKeptCodexBackgroundWork(
    session.backgroundTasks,
    keptTurns,
    connection.relay?.endedWork()?.command,
    connection.relay?.openWork()?.command ?? kept.open,
    kept.spawns
  )
  // Last: the tracker has seen each helper working (restate), so the end given here closes its
  // card. Only a helper whose latest turn ended is settled, so no later turn of it is buffered.
  if (rebuilt && translator) {
    settleKeptCodexHelperTurns(translator, sessionId, opened.threadId, keptTurns)
  }
  connection.relay?.releaseOutput()
  current()
  acquisitions.deleteIfCurrent(sessionId, attempt)
  session.skillReport = new CodexSkillReport({
    connection,
    cwd: launch.cwd,
    sessionId,
    isCurrent: () => sessions.get(sessionId) === session && !session.ended,
    publish: () => input.events?.publish(),
    ...(deps.requestTimeoutMs !== undefined ? { timeoutMs: deps.requestTimeoutMs } : {}),
    ...(deps.logger ? { logger: deps.logger } : {})
  })
  session.skillReport.refresh()
  return {
    link,
    ...(installed
      ? {
          instructionPolicy: installed.policy,
          instructionContext: {
            account: launch.instructionInstallation!.account,
            digest: launch.instructionInstallation!.snapshot.digest,
            filesIncluded: installed.filesIncluded
          }
        }
      : {}),
    reportedOptions: reportedCodexSessionOptions(session)
  }
}
