import { withStructuredHistoryInvocation } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-invocation'
import { retryAcpRequest } from '../../protocol/acp-request-retry'
import { observeAcpForkSupport } from '../../capabilities/acp-fork-support'
// An ACP child's handshake, run after the host has published it: initialize, reopen the chat's
// session or start a new one, then return its protocol facts to the host. A saved session the agent
// moved to another folder is reopened there; one it cannot reopen is replaced by a new one, with a
// warning row that any later start writes if this one never did; while a reopened session replays
// its history, nothing it sends is written except context usage, and afterwards the turns of it the
// chat never saw are added once.

import type { StructuredAgentSessionAcquireInput } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { StructuredAgentSessionProviderOpenResult } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-provider-open-contract'
import {
  ACP_REOPEN_FAILED,
  AcpConversationBackendChanged,
  acpReplacement,
  acpVerifyReplacementSession,
  createAcpSavedModelProbe,
  failKeepingSavedAcpSession,
  reopenAcpSession,
  type acpReopenTakeover
} from './acp-session-reopen-failure'
import type { AcpAgentError } from '../../transport/acp-errors'
import { acpStartWarningRows } from './acp-start-warning-rows'
import { acpTurnsDialectDeps } from './acp-turns-dialect-deps'
import { acpBeforeResumeReplacement } from './acp-session-replacement-log'
import { catchUpAcpHistory } from '../../history/acp-history-catch-up'
import type { AcpLoadHistoryFrame } from '../../history/acp-history-replay'
import { acpAgentName } from '../acp-structured-agent-definitions'
import { settleAcpSessionMigration } from '../../launch/acp-session-store-migration'
import { probeAcpChildStops } from '../../turns/acp-structured-child-stop'
import { settleAcpSteering, startAcpSteering } from '../../turns/acp-steering-support'
import { startAcpSessionClassified } from '../../launch/acp-auth-error-classifier'
import type { AcpStructuredConnection } from '../../process/acp-structured-connection'
import type { AcpStructuredLane } from '../../journal/acp-structured-lane'
import { readAcpUsageLimitReset } from '../../turns/acp-usage-limit-reset'
import { notifyAcpAuthObserved } from '../../launch/acp-launch-invocation'
import type { AcpStructuredLaunch } from '../../launch/acp-structured-launch-resolution'
import type { AcpStructuredOptions } from '../../options/acp-structured-options'
import type { AcpStructuredPrompts } from '../../requests/acp-structured-prompts'
import { acpSessionOpenFields } from '../../launch/acp-session-meta'
import {
  acpInitializedAgentVersion,
  reconcileAcpSessionAutoPermission
} from '../../launch/acp-launch-permission-modes'
import { openAcpSessionWithMcpCommands } from './acp-mcp-command-refusal'
import { openAcpSessionReportingMcpServers } from './acp-session-open-mcp-report'
import type { AcpStructuredSessionAdapterDeps } from '../acp-structured-session-adapter-deps'
import { AcpStructuredTurns } from '../../turns/acp-structured-turns'
import type { AcpStructuredTurnsDeps } from '../../turns/acp-turn-dispatch-contract'
import { acpNoModelSelected } from '../../turns/acp-model-command'
import { applyAcpHandshakePermissionMode } from '../../options/acp-live-permission-mode'
import * as cursorSync from '../../options/acp-resume-cursor-sync'
import {
  acpDeferredPermissionHooks,
  deferAcpPermissionMode
} from '../../options/acp-deferred-permission-mode'
import { createAcpReadingControl } from '../acp-session-lane-slot'
import {
  acpKeepsSessionAfterLoss,
  assertAcpStartingSession,
  type AcpStructuredChild
} from '../children/acp-structured-child'

type AcpHandshakeInput = {
  acquire: StructuredAgentSessionAcquireInput
  signal: AbortSignal
  allowAutoFallback?: boolean
  onStartingMcpServers?: (names: readonly string[]) => void
  deps: AcpStructuredSessionAdapterDeps
  generation: string
  launch: AcpStructuredLaunch
  connection: AcpStructuredConnection
  options: AcpStructuredOptions
  prompts: AcpStructuredPrompts
  child: AcpStructuredChild
  abandoned: () => boolean
  lanes: {
    create: (providerSessionId: string, attaching?: boolean) => AcpStructuredLane
    clear: () => void
    /** The attach window is over: what the agent replayed in it, when it was kept. */
    finishLoad: () => AcpLoadHistoryFrame[] | null
    setReadingPaused?: (paused: boolean) => void
  }
  onSettled: AcpStructuredTurnsDeps['settle']
  onSessionLost: AcpStructuredTurnsDeps['sessionLost']
  poisoned?: { has: (id: string) => boolean; clear: (id: string) => void }
  onCancelTimeout?: AcpStructuredTurnsDeps['onCancelTimeout']
}

export async function initializeAcpStructuredSession(
  input: AcpHandshakeInput
): Promise<StructuredAgentSessionProviderOpenResult> {
  const { acquire, deps, launch, connection, options, prompts, child, onSettled } = input
  const { spec, cwd, env, resume } = launch
  const authSnapshot = launch.authSnapshot ?? spec.captureAuthSnapshot?.(launch)
  const backend = spec.conversationBackend
  const sessionId = acquire.identity.sessionId
  const now = deps.now ?? Date.now
  const launchedAtMs = now()
  const assertStarting = () => assertAcpStartingSession(child, input.abandoned)
  const agentName = acpAgentName(spec.agent)
  assertStarting()
  const initialized = await connection.initialize()
  assertStarting()
  const agentVersion = acpInitializedAgentVersion(initialized)
  const sessionPermission = reconcileAcpSessionAutoPermission({
    child,
    options,
    launchVersion: launch.version,
    agentVersion,
    wanted: acquire.permissionMode,
    fullAccess: launch.fullAccess,
    kept: Boolean(connection.kept),
    allowAutoFallback: input.allowAutoFallback,
    agentName
  })
  observeAcpForkSupport(spec.agent, initialized)
  const acceptsMeta = launch.sessionMeta && launch.takesSessionMeta?.(initialized)
  const sessionMetaRefused = acceptsMeta === false
  if (sessionMetaRefused && !launch.sessionMetaOptional) {
    const version = initialized.agentInfo?.version
    throw new Error(
      `${agentName}${version ? ` ${version}` : ''} cannot take this chat's standing instructions, so it did not start`
    )
  }
  options.adoptInitialize(initialized)
  const meta = await spec.resolveSessionMeta?.({ initialized, cwd, env, signal: input.signal })
  assertStarting()
  // Choose authentication using the execution host's launch environment.
  const authMethodId =
    connection.kept && backend && resume?.cursor
      ? undefined
      : spec.authMethod?.({
          advertised: (initialized.authMethods ?? []).map((method) => method.id),
          env,
          antigravityChatAuth: launch.antigravityChatAuth
        })
  const setup = {
    authMethodId,
    ...(spec.authMethodBeforeSession ? { authenticateBeforeSession: true } : {}),
    authMethodUnavailableMessage: spec.authMethodUnavailableMessage,
    resumePreference: spec.resumePreference
  }
  let started: Awaited<ReturnType<AcpStructuredConnection['start']>> | null = null
  let liveLane: AcpStructuredLane | null = null
  let takeover: Awaited<ReturnType<typeof acpReopenTakeover>> | null = null
  let reopenRefusal: AcpAgentError | undefined
  let replayed: AcpLoadHistoryFrame[] | null = null
  const acceptSession = (accepted: NonNullable<typeof started>): void => {
    assertStarting()
    if (accepted.kind === 'new') {
      if (backend) {
        acpVerifyReplacementSession(accepted.sessionId, resume?.sessionId, takeover)
      }
      liveLane = input.lanes.create(accepted.sessionId)
      assertStarting()
    } else if (!connection.kept && backend?.movedAfterResume?.(resume?.cursor, accepted.response)) {
      // Refuse the response before the connection binds future requests to this session.
      throw new AcpConversationBackendChanged()
    }
    options.adoptSession(accepted.response, accepted.kind === 'new' ? 'new' : 'loaded')
  }
  if (resume && (resume.poisoned || input.poisoned?.has(resume.sessionId))) {
    deps.logger?.warn(ACP_REOPEN_FAILED, {
      scope: 'acp-restore-failed',
      error: 'poisoned',
      sessionId
    })
    takeover = acpReplacement(resume.key, backend ? 'poisoned' : 'restore-failed', now())
  } else if (resume) {
    takeover = connection.kept
      ? null
      : acpBeforeResumeReplacement(deps.logger, launch, resume, sessionId, now())
  }
  const startSession = (openCwd: string, reopen: boolean, resumeSessionId?: string) => {
    const open = () =>
      openAcpSessionWithMcpCommands(launch, openCwd, (mcpServers) => {
        assertStarting()
        return startAcpSessionClassified(
          connection,
          {
            cwd: openCwd,
            mcpServers,
            ...(resumeSessionId ? { sessionId: resumeSessionId } : {}),
            ...acpSessionOpenFields(
              launch,
              meta,
              sessionMetaRefused,
              reopen,
              sessionPermission.permissionMeta
            ),
            ...setup
          },
          acceptSession,
          launch,
          launchedAtMs
        )
      })
    return openAcpSessionReportingMcpServers(input, initialized, openCwd, open)
  }
  if (resume && !takeover) {
    const reopenIn = (cwd: string) =>
      retryAcpRequest(
        async () => {
          liveLane?.dispose()
          input.lanes.clear()
          const attaching = input.lanes.create(resume.sessionId, true)
          liveLane = attaching
          const opened = await startSession(cwd, true, resume.sessionId)
          assertStarting()
          const frames = input.lanes.finishLoad()
          attaching.translator.finishLoad()
          return { opened, frames, lane: attaching }
        },
        { signal: input.signal, assertCurrent: assertStarting }
      )
    const outcome = await reopenAcpSession({
      resume,
      dialect: spec.dialect,
      cwd,
      initialized,
      connection,
      assertStarting,
      abandoned: input.abandoned,
      signal: input.signal,
      now,
      warn: (fields) => deps.logger?.warn(ACP_REOPEN_FAILED, { ...fields, sessionId }),
      reopenIn,
      catchUpOnRestoreFailure: Boolean(backend)
    })
    if ('reopened' in outcome) {
      ;({ opened: started, frames: replayed, lane: liveLane } = outcome.reopened)
    } else {
      takeover = outcome.takeover
      reopenRefusal = outcome.refusal
    }
  }
  await settleAcpSessionMigration(launch, connection.kept, started, resume, assertStarting)
  if (!started || !liveLane) {
    liveLane?.dispose()
    input.lanes.clear()
    started = await startSession(launch.cwd, false)
    assertStarting()
  }
  if (!liveLane) {
    throw new Error('ACP session did not open')
  }
  if (reopenRefusal) {
    try {
      const mayReturn = await spec.dialect.savedModelMayReturn?.(
        reopenRefusal,
        options.read().models.map((model) => model.id),
        (acquire.options ?? launch.intendedOptions)?.model,
        createAcpSavedModelProbe({
          dialect: spec.dialect,
          connection,
          options,
          initialized,
          launchVersion: launch.version,
          replacementSessionId: started.sessionId,
          signal: input.signal,
          assertStarting,
          timeoutMs: deps.optionWriteTimeoutMs
        })
      )
      assertStarting()
      if (mayReturn) {
        // Discard the unused replacement lane before closing so late probe output cannot reach the journal.
        liveLane.dispose()
        input.lanes.clear()
        await failKeepingSavedAcpSession(
          mayReturn,
          reopenRefusal,
          connection,
          initialized,
          started.sessionId
        )
      }
    } finally {
      options.commandReply = null
    }
  }
  cursorSync.assertAcpOpenModelList(spec, Boolean(connection.kept), options)
  // Session open completed (session/new, load, or resume), so MCP startup cache reconciliation is done.
  child.releaseSpawnWindow?.()
  // Only a load that reopened the chat's own conversation catches up, and only from what that
  // conversation replayed; a replacement session has no history of the chat's to add.
  if (
    replayed &&
    spec.historyCatchUp &&
    !takeover &&
    started.kind !== 'new' &&
    started.sessionId === resume?.sessionId &&
    acquire.events
  ) {
    const sink = acquire.events
    await withStructuredHistoryInvocation(child, input.signal, (signal) =>
      catchUpAcpHistory({
        signal,
        frames: replayed,
        identity: spec.historyCatchUp!,
        sink,
        sessionId,
        agent: spec.agent,
        providerSessionId: started.sessionId,
        dialect: spec.dialect,
        assertCurrent: assertStarting,
        ...(deps.logger ? { logger: deps.logger } : {})
      })
    )
    assertStarting()
  }
  const childStops = await probeAcpChildStops(connection, spec.dialect, initialized)
  // `asked` is not awaited: a slow answer must not hold the chat's start.
  const { announced: steering, asked } = startAcpSteering(child, initialized)
  assertStarting()
  if (
    spec.agent === 'cursor' &&
    started.kind === 'new' &&
    !connection.kept &&
    launch.handoffFrom &&
    launch.handoffFrom !== spec.agent
  ) {
    liveLane.translator.context.awaitHandoffUsage()
  }
  liveLane.apply(liveLane.translator.contextModels(started.response.models, now()))
  const { deferred, permissionFallback } = await applyAcpHandshakePermissionMode({
    child,
    connection,
    options,
    agentName,
    reopen: started.kind !== 'new',
    keepStricterMode: resume?.adopted && spec.dialect.keepStricterAdoptedMode,
    wanted: acquire.permissionMode,
    allowAutoFallback: input.allowAutoFallback,
    launchVersion: launch.version,
    agentVersion,
    signal: input.signal,
    assertStarting
  })
  const { link, resumeCursor } = await cursorSync.completeAcpHandshakeLink(input, started, takeover)
  const warnings = await acpStartWarningRows(launch, takeover, initialized, started)
  assertStarting()
  const reading = liveLane
  child.unbindReadingControl = acquire.events?.bindReadingControl?.(
    createAcpReadingControl(connection, reading, input.lanes.setReadingPaused)
  )
  if (connection.exited || connection.closed) {
    throw new Error(connection.stderrTail() || `${spec.command} exited while starting`)
  }
  if (warnings.length > 0) {
    reading.apply(warnings)
  }
  assertStarting()
  child.resumed = started.kind !== 'new'
  child.childStops = childStops
  child.lane = liveLane
  cursorSync.bindAcpResumeCursor(child, deps, resumeCursor)
  readAcpUsageLimitReset(child, now)
  child.turns = new AcpStructuredTurns({
    connection,
    withdrawRequests: () => prompts.withdrawAll(),
    requestsOpen: () => prompts.size > 0,
    agentKept: Boolean(connection.kept),
    withdrawPromptRequests: (clientMessageId) => prompts.withdrawPrompt(clientMessageId),
    lane: liveLane,
    agentName,
    ...acpTurnsDialectDeps(launch, child, started.sessionId, steering, now),
    now,
    settle: onSettled,
    sessionLost: input.onSessionLost,
    keepSessionAfterLoss: (error) => acpKeepsSessionAfterLoss(child, error),
    cancelGraceMs: deps.stopGraceMs,
    onCancelTimeout: input.onCancelTimeout,
    modelRefusal: (error) => acpNoModelSelected(spec.dialect, options, error)
  })
  void settleAcpSteering(child, asked, deps.onEvent)
  if (deferred !== undefined) {
    deferAcpPermissionMode(child, deferred, acpDeferredPermissionHooks(child, deps))
  }
  if (takeover && resume) {
    input.poisoned?.clear(resume.sessionId)
  }
  notifyAcpAuthObserved(spec, true, launch, authSnapshot)
  return {
    link,
    // agy keeps session/new's appended prompt on resume and through compaction.
    ...(spec.agent === 'antigravity' &&
    acceptsMeta &&
    !launch.sessionMetaOptional &&
    !connection.kept
      ? { promptAfterCompaction: 'opening' as const }
      : {}),
    reportedOptions: options.observedCurrent(child.permissionModes),
    ...((spec.dialect.steerCommand && options.hasSteerCommand) || steering?.live
      ? { steering: 'inject' as const }
      : {}),
    catalogListing: options.modelListing.start(Boolean(connection.kept)),
    ...((permissionFallback ?? sessionPermission.permissionFallback)
      ? { permissionFallback: permissionFallback ?? sessionPermission.permissionFallback }
      : {})
  }
}
