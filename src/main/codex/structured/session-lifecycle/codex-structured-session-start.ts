import type { initializeNamedCodexLaunch } from '../acquisition/codex-structured-connection-opener'
import { extractCodexDatedPlainRolloutSuffix } from '../threads/codex-gone-run-rollout'
import { DEFAULT_CODEX_REQUEST_TIMEOUT_MS } from '../../app-server/codex-app-server-connection'
import { restateKeptCodexBackgroundWork } from '../threads/codex-kept-turn-ordinals'
import { settleCodexUnprovenCommands } from '../background-work/codex-background-terminals'
import type { KeptCodexSnapshot } from '../threads/codex-kept-snapshot'
import { reopenKeptCodexState, type KeptCodexHelperLeads } from '../threads/codex-kept-reopen'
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
import { resolveCodexSubagentEfforts } from '../background-work/codex-subagent-effort'
import type { CodexSubagentExecutions } from '../background-work/codex-subagent-executions'
import type { CodexDispatchEchoes } from '../turns/codex-structured-dispatch-echo'
import type { CodexJournalTranslator } from '../journal/codex-structured-journal-contracts'
import { codexProviderHandleLink } from '../acquisition/codex-structured-owner-identity'
import { unsavedCodexCopy } from '../threads/codex-external-lock-fork'
import { codexOpenCatchUps } from '../threads/codex-structured-thread-catch-up'
import * as codexBotTools from '../launch/codex-bot-tools-fit'
import { prepareCodexThreadLaunch } from '../launch/codex-background-compaction'
import { withCodexReadOnlyMcpOff } from '../prompts/codex-structured-read-only'
import { NATIVE_CHAT_SCRATCH_DIR_ENV } from '../../../native-chat/conversation-files/native-chat-visuals-delivery'
import * as codexSessionOptions from '../catalog/codex-structured-session-options'
import { CodexSkillReport } from '../catalog/codex-structured-skill-report'
import { codexMessageInputOptions } from '../../../../shared/agent-session/options/codex-message-compiler'
import { codexAcquireCatalogAccess } from '../catalog/codex-structured-acquire-catalog'
import {
  CODEX_DEFAULT_SERVICE_TIER,
  openedCodexServiceTier,
  reportedCodexThreadOptions
} from '../catalog/codex-structured-service-tier'
import { readCodexConfiguredLaunchDefaults } from '../launch/codex-configured-launch-defaults'
import * as codexFreshness from '../launch/codex-launched-cli-freshness'
import { runWhileSettlingKeptCodexSession } from '../launch/codex-auth-retirement'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import * as sessionState from './codex-structured-session-state'
import type { CodexStructuredSessionTeardown } from './codex-structured-session-teardown'

type CodexOpenContext = {
  named?: Awaited<ReturnType<typeof initializeNamedCodexLaunch>>
  mcpApps: boolean
  input: StructuredAgentSessionAcquireInput
  deps: sessionState.CodexStructuredSessionAdapterDeps
  launch: sessionState.CodexStructuredLaunch
  account: AgentSessionAccountKind | undefined
  sessions: Map<string, sessionState.CodexSession>
  acquisitions: sessionState.CodexAcquisitionRegistry
  attempt: sessionState.CodexAcquisitionAttempt
  connection: CodexAppServerConnection
  sharedServer: boolean
  translator: CodexJournalTranslator | null
  dispatchEchoes: CodexDispatchEchoes
  subagentExecutions: CodexSubagentExecutions
  setPrimaryThreadId: (threadId: string) => void
  forceCloseUnexpected: CodexStructuredSessionTeardown['forceCloseUnexpected']
  unbindReadingControl?: () => void
}

function codexSessionHeldByOther(
  sessions: Map<string, sessionState.CodexSession>,
  acquisitions: sessionState.CodexAcquisitionRegistry,
  attempt: sessionState.CodexAcquisitionAttempt,
  resumeThreadId: string | null
): boolean {
  if (resumeThreadId === null) {
    return false
  }
  for (const s of sessions.values()) {
    if (!s.ended && s.threadId === resumeThreadId) {
      return true
    }
  }
  return acquisitions.holdsThread?.(resumeThreadId, attempt) === true
}

function codexSessionRolloutHome(launch: sessionState.CodexStructuredLaunch): string {
  return launch.codexHome || launch.env?.CODEX_HOME || getSystemCodexHomePath()
}

function codexSessionLineageIds(
  threadId: string,
  priorThreadIds: readonly string[] | undefined,
  forkedFromThreadId: string | undefined
): string[] | undefined {
  const ids = [
    ...new Set([
      threadId,
      ...(priorThreadIds ?? []),
      ...(forkedFromThreadId ? [forkedFromThreadId] : [])
    ])
  ]
  return ids.length > 1 ? ids : undefined
}

function codexOpenedLinkOrigin(
  opened: { supersededThreadId?: string; forkedFromThreadId?: string },
  resumeThreadId: string | null
) {
  if (opened.supersededThreadId) {
    return { resumed: false as const, supersedesThreadId: opened.supersededThreadId }
  }
  if (opened.forkedFromThreadId) {
    return { resumed: false as const, forkedFromThreadId: opened.forkedFromThreadId }
  }
  return { resumed: resumeThreadId !== null }
}

/** When this start may go on in a copy of a thread another app holds, and who cleans one up. */
function codexCopyPolicy(
  { launch, sessions, acquisitions, attempt, sharedServer, deps }: CodexOpenContext,
  sessionId: string
): Partial<Parameters<typeof codexBotTools.openCodexThreadFitted>[1]> {
  return {
    heldByOtherSession: () =>
      codexSessionHeldByOther(sessions, acquisitions, attempt, launch.resumeThreadId),
    // A shared server's late reply can't be cleaned up without racing its other chats.
    copyBlocked: launch.rewindPending === true || sharedServer,
    rolloutHome: codexSessionRolloutHome(launch),
    onForkSent: (discard) => {
      attempt.discardFork = discard
    },
    onForkLeft: (forkThreadId, error) =>
      deps.logger?.warn('deleting an unused copy of a Codex thread failed', {
        scope: 'codex-lock-fork',
        sessionId,
        threadId: forkThreadId,
        error
      })
  }
}

/** The session deletes its copy on close until the host starts saving it as the chat's own. */
function handCopyToSession(
  attempt: sessionState.CodexAcquisitionAttempt,
  session: sessionState.CodexSession
): Pick<StructuredAgentSessionProviderOpenResult, 'linkNotice' | 'unsavedCopy'> {
  const discardFork = attempt.discardFork
  const { claim, discard, discardOnClose } = unsavedCodexCopy(async () => discardFork?.())
  attempt.discardFork = undefined
  session.discardCopy = discardOnClose
  return { linkNotice: 'continued-in-copy', unsavedCopy: { claim, discard } }
}

/** The host owns the open promise and closes the spawned child if this rejects. */
export async function openCodexStructuredSession(
  start: CodexOpenContext,
  openInput: StructuredAgentSessionProviderOpenInput
): Promise<StructuredAgentSessionProviderOpenResult> {
  const { input, deps, launch, sessions, acquisitions, attempt, connection, translator } = start
  const sessionId = input.identity.sessionId
  const log = { sessionId, ...(deps.logger ? { logger: deps.logger } : {}) }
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
    sessionState.assertCodexConnectionOpen(connection, sessionId)
  }
  const wait = <T>(p: Promise<T>): Promise<T> => waitForPromiseWithSignal(p, openInput.signal)
  const freshness = attempt.freshness
  current()
  const init = start.named
    ? start.named.init
    : await wait(initializeCodexAppServerConnection(connection, null, { mcpApps: start.mcpApps }))
  current()
  // A read-only thread opens only with every MCP server its config has turned off.
  const opening = await wait(withCodexReadOnlyMcpOff(connection, launch, deps.requestTimeoutMs))
  current()
  const prepared = await wait(prepareCodexThreadLaunch(connection, opening, { init, log }))
  current()
  const commandEnv = {
    ...launch.commandEnv,
    ...(launch.visuals ? { [NATIVE_CHAT_SCRATCH_DIR_ENV]: launch.visuals.folder } : {})
  }
  const opened = await wait(
    codexBotTools.openCodexThreadFitted(
      connection,
      {
        ...prepared.launch,
        commandEnv,
        ...codexCopyPolicy(start, sessionId)
      },
      { timeoutMs: deps.requestTimeoutMs ?? null, signal: openInput.signal },
      log
    )
  )
  current()
  const { threadId } = opened
  start.setPrimaryThreadId(threadId)
  attempt.window.appliedSettings.observe(opened)
  const returnedTurns = Array.isArray(opened.thread?.turns) ? opened.thread.turns : []
  const resumed = launch.resumeThreadId !== null && !opened.supersededThreadId
  const keptRunning = connection.relay?.reattached === true
  const rebuilt = connection.relay?.rebuilt === true
  const leads: KeptCodexHelperLeads = { spawned: new Map(), working: new Map() }
  const catchUp = codexOpenCatchUps(attempt, openInput.signal, {
    ...log,
    connection,
    subagentExecutions: start.subagentExecutions,
    assertCurrent: current,
    ...(deps.requestTimeoutMs !== undefined ? { timeoutMs: deps.requestTimeoutMs } : {})
  })
  const lineageThreadIds = codexSessionLineageIds(
    threadId,
    launch.priorThreadIds,
    opened.forkedFromThreadId
  )
  if (!keptRunning && translator && input.events && (returnedTurns.length > 0 || resumed)) {
    await waitForPromiseWithSignal(
      // A copy can still be given up, so what it inherited is saved as its source's.
      catchUp(input.events, opened.forkedFromThreadId ?? threadId, {
        ...(opened.forkedFromThreadId ? { readThreadId: threadId } : {}),
        ...(lineageThreadIds ? { lineageThreadIds } : {}),
        returnedTurns,
        paginate: opened.historyMode === 'paginated' || returnedTurns.length === 0,
        liveTurns: rebuilt,
        // What it sees of its helpers leads their rebuild.
        ...(rebuilt
          ? {
              onSpawn: (child, turnId, item) =>
                leads.spawned.set(child, { threadId, turnId, item }),
              onHelperCards: (cards) => Object.assign(leads, cards),
              onTurnIds: (turnIds, turnStarts) => Object.assign(leads, { turnIds, turnStarts })
            }
          : {}),
        onReceipt: (clientMessageId, providerIdentity) =>
          deps.onDispatchSettledLate?.({ sessionId, clientMessageId, providerIdentity })
      }),
      openInput.signal
    )
    current()
  }
  // The agent's own state first; the replay released after it only fills in content.
  const events = input.events
  const keptHelpers: Parameters<typeof reopenKeptCodexState>[0]['helpers'] =
    rebuilt && events
      ? {
          leads,
          executions: start.subagentExecutions,
          catchUp: (threadId, helper, onSpawn, onTurnIds, timeoutMs) =>
            catchUp(events, threadId, { liveTurns: true, helper, onSpawn, onTurnIds, timeoutMs })
        }
      : undefined
  // Even a kept server can start a new thread. Codex can't list turns before its first message.
  const kept: KeptCodexSnapshot =
    (keptRunning || rebuilt) && translator && !opened.ephemeral && resumed
      ? await waitForPromiseWithSignal(
          reopenKeptCodexState({
            connection,
            translator,
            sessionId,
            threadId,
            journal: events?.journalHistory?.() ?? null,
            timeoutMs: deps.requestTimeoutMs ?? DEFAULT_CODEX_REQUEST_TIMEOUT_MS,
            signal: openInput.signal,
            ...(keptHelpers ? { helpers: keptHelpers } : {}),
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
  const [serviceTier, launchedCli] = await wait(
    Promise.all([
      openedCodexServiceTier(
        opened,
        async () =>
          start.named?.configured ??
          readCodexConfiguredLaunchDefaults(connection, deps.requestTimeoutMs, launch.cwd)
      ),
      codexFreshness.captureCodexLaunchedCli(launch, init, sessionId, connection.relay, freshness)
    ])
  )
  current()
  const catalogAccess = codexAcquireCatalogAccess(deps, launch, sessionId)
  const session: sessionState.CodexSession = {
    ...(launch.readOnly ? { readOnly: launch.readOnly } : {}),
    ...(opened.ephemeral ? { ephemeral: true as const } : {}),
    ...(prepared.backgroundCompactionApplied !== undefined
      ? { backgroundCompactionApplied: prepared.backgroundCompactionApplied }
      : {}),
    events: input.events,
    account: start.account,
    codexHome: launch.codexHome,
    launchedCli,
    connection,
    ...sessionState.codexSessionLifecycle(input.fence, generation, attempt.auth ?? { epoch: 0 }),
    threadId,
    modelProvider: opened.modelProvider,
    modelProviderDefaultEndpoint: opened.modelProviderDefaultEndpoint,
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
        turn.threadId === threadId && turn.status === 'inProgress' ? [turn.turnId] : []
      )
    ),
    abortedTurnIds: new Set(),
    prompts: attempt.window.prompts,
    options: codexSessionOptions.restoredCodexSessionOptions(input.options),
    reportedOptions: reportedCodexThreadOptions(opened),
    nativeDefaults: serviceTier ? { serviceTier } : {},
    appliedTurnOptions: {
      ...(opened.model ? { model: opened.model } : {}),
      ...(opened.effort ? { effort: opened.effort } : {}),
      ...(serviceTier ? { serviceTier } : {})
    },
    appliedTurnInputOptions: codexMessageInputOptions(input.options ?? {}, {
      serviceTier: serviceTier ?? CODEX_DEFAULT_SERVICE_TIER,
      interactionMode: 'default'
    }),
    appliedSettings: attempt.window.appliedSettings,
    ...(catalogAccess ? { catalogAccess } : {}),
    dispatchEchoes: start.dispatchEchoes,
    translator,
    backgroundTasks: new CodexBackgroundTaskTracker(
      threadId,
      start.subagentExecutions,
      codexChildWorkSink(sessionId, deps, input.events)
    ),
    forceCloseUnexpected: (reason) =>
      start.forceCloseUnexpected(sessionId, input.fence, generation, reason),
    ...(start.unbindReadingControl ? { unbindReadingControl: start.unbindReadingControl } : {})
  }
  current()
  sessions.set(sessionId, session)
  const copy = opened.forkedFromThreadId ? handCopyToSession(attempt, session) : {}
  for (const event of attempt.window.drain()) {
    event()
  }
  restateKeptCodexBackgroundWork(
    session.backgroundTasks,
    keptTurns,
    connection.relay?.endedWork()?.command,
    connection.relay?.openWork()?.command ?? kept.open,
    kept.spawns,
    start.subagentExecutions
  )
  runWhileSettlingKeptCodexSession(session, kept.settleUnrebuilt)
  // A command that died while no app was attached sends no frame to prompt this check.
  const drained = connection.relay?.releaseOutput()
  void drained?.then(() => settleCodexUnprovenCommands(sessions, sessionId, session, deps))
  current()
  acquisitions.deleteIfCurrent(sessionId, attempt)
  if (keptTurns.length > 0 || kept.spawns.length > 0) {
    resolveCodexSubagentEfforts(sessions, sessionId, session, deps)
  }
  session.skillReport = new CodexSkillReport({
    connection,
    cwd: launch.cwd,
    sessionId,
    isCurrent: () => sessions.get(sessionId) === session && !session.ended,
    publish: () => input.events?.publish({ activity: false }),
    ...(deps.requestTimeoutMs !== undefined ? { timeoutMs: deps.requestTimeoutMs } : {}),
    ...(deps.logger ? { logger: deps.logger } : {})
  })
  void session.skillReport.refresh()
  const suffix = extractCodexDatedPlainRolloutSuffix(opened.thread?.path, threadId)
  return {
    link: codexProviderHandleLink({
      threadId,
      ...(suffix ? { codexRolloutSuffix: suffix } : {}),
      ...codexOpenedLinkOrigin(opened, launch.resumeThreadId),
      fence: input.fence,
      linkId: deps.mintLinkId?.(),
      observedAt: deps.now?.() ?? Date.now()
    }),
    ...copy,
    reportedOptions: codexSessionOptions.reportedCodexSessionOptions(session),
    // A compaction restores this launch's instructions, but a thread already loaded keeps older ones.
    ...(!resumed || !(keptRunning || rebuilt || start.sharedServer)
      ? { promptAfterCompaction: 'opening-or-launch' as const }
      : {})
  }
}
