import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { withoutBlockedFullAccessWords } from '#shared/agent-launch/permissions/agent-full-access-args'
import {
  CLAUDE_READER_DRAIN_AFTER_EXIT_MS,
  type ClaudeStreamJsonConnection
} from '../../claude-stream-json-connection'
import type { ClaudeLateDispatchOutcome } from '../claude-structured-dispatch-state'
import type { AgentSessionAcquisition } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import {
  launchedAgentCliOwner,
  type AgentCliOwner
} from '../../../agent-cli-update/agent-cli-own-install'
import {
  claudeChatConnectionOpener,
  keptClaudeAgentRelay
} from '../../relay/claude-kept-agent-connection'
import { noteClaudeFolderUntrusted } from '../launch/claude-structured-workspace-trust'
import { allowedClaudeLaunchOptions } from '../launch/claude-structured-permission-options'
import { claudeLaunchPermissions } from '../permissions/claude-structured-inbound-control'
import * as replay from '../turns/claude-replay-turn-resolution'
import { claudeFrameSendFacts } from '../turns/claude-command-lifecycle'
import { claudeSessionStateEndsTurn } from '../turns/claude-session-state-turn-over'
import { reportClaudeHeldSends } from '../dispatch/claude-held-send-reports'
import { settleClaudeTurnEndWaiters } from '../turns/claude-request-end-wait'
import * as proof from '../startup/claude-structured-init-proof'
import { withClaudeConfigDirEnv } from '../launch/claude-config-dir-pin'
import { claudeProcessIdentity } from './claude-structured-owner-identity'
import { ClaudePromptRegistry } from '../permissions/claude-prompt-registry'
import { adoptClaudeStructuredSpawnOptions } from '../launch/claude-structured-spawn-options'
import * as observations from '../turns/claude-structured-execution-observations'
import { reportClaudeOptions } from '../startup/claude-structured-session-publication'
import * as publication from '../startup/claude-structured-session-publication'
import type * as sessionState from '../claude-structured-session-state'
import { resolveClaudeAcquisitionError } from './claude-structured-session-close'
import {
  providerExitObserved,
  startupAcquisitionRefusal
} from '../../../native-chat/agent-session-wire/startup/structured-agent-session-failure-text'
import * as startupExit from '../startup/claude-structured-session-startup-exit'
import { readClaudeTranscriptEntryUuid } from '../../transcripts/claude-transcript-entry-uuid'
import { claudeTurnResumePointWriter } from '../turns/claude-structured-resume-point'
import { withAgentSessionCreatePhase } from '../../../observability/agent-session-instrumentation'
import {
  resolveClaudeAcquisitionLaunch,
  verifyClaudeTargetAuth
} from '../launch/claude-structured-acquisition-launch'
import * as journal from '../journal/claude-structured-session-journal-control'
import { isRootClaudeFrame } from '../turns/claude-turn-opening'
import * as outcome from '../startup/claude-structured-startup-outcome'
import { claudeStartupResultError } from '../../sdk-transport/claude-stream-json-exit-error'
import * as ui from './claude-structured-plugin-ui-recovery'
import { observeClaudeRootInit } from '../permissions/claude-permission-mode-ladder'
import { claudeBypassRefused } from '../permissions/claude-full-access-refusal'
import {
  acceptsClaudeAcquisitionMessage,
  reportClaudeSystemDefaultSignIn,
  withoutKeptClaudeUsage,
  withClaudeAcquisitionUsage
} from './claude-structured-acquisition-frames'

function pickClaudeChildEnded(current: Error | null, incoming: Error): Error {
  if (
    !current ||
    (!startupAcquisitionRefusal(current) &&
      providerExitObserved(incoming) &&
      !providerExitObserved(current))
  ) {
    return incoming
  }
  return current
}

function asClaudeError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value))
}

async function awaitClaudeAcquisitionFailure(
  connection: Pick<ClaudeStreamJsonConnection, 'faulted' | 'exited'>,
  readChildEnded: () => Error | null,
  fallback: () => Error
): Promise<Error> {
  const existing = readChildEnded()
  if (existing) {
    return existing
  }
  if (connection.faulted && connection.exited) {
    const settled = await withTimeout(
      connection.exited,
      CLAUDE_READER_DRAIN_AFTER_EXIT_MS,
      undefined
    )
    if (settled) {
      return readChildEnded() ?? settled
    }
  }
  return readChildEnded() ?? fallback()
}

export async function acquireClaudeSession(
  args: Omit<Parameters<typeof resolveClaudeAcquisitionLaunch>[0], 'previous' | 'attempt'>
): Promise<AgentSessionAcquisition> {
  const { input, deps, sessions, acquisitions, exits, naming, callbacks } = args
  const sessionId = input.identity.sessionId
  const prompts = new ClaudePromptRegistry()
  const { previous, attempt } = acquisitions.start(sessionId, prompts)
  let unbindReadingControl: (() => void) | undefined
  let liveSession: sessionState.ClaudeSession | null = null
  let firstRootInit: sessionState.ClaudeSession['firstRootInit']
  let rootPlugins: readonly unknown[] | undefined
  let observedLeafUuid: string | null = null,
    launched: ReturnType<typeof withClaudeAcquisitionUsage> | null = null
  // Preserve the CLI diagnostic when SDK cleanup reports a generic error.
  let childEnded: Error | null = null
  const initProof = proof.createClaudeInitProof()
  const startup = outcome.createClaudeStartupOutcome()
  const childFailed = (error: Error, ended?: Promise<unknown>): void => {
    liveSession?.historyCatchUp?.abort()
    childEnded = pickClaudeChildEnded(childEnded, error)
    void (ended
      ? ended.then(startup.fail)
      : outcome.endsClaudeStartup(error) && startup.fail(error))
    initProof.reject(error)
  }
  // Until proven, and for a kept agent, nobody can say whose Claude Code runs.
  let cliOwner: AgentCliOwner = 'unknown'
  const delivery = { attempt, initProof, callbacks, sessionId, sessions }
  const translator = journal.createClaudeSessionJournalTranslator(
    input.events,
    String(input.fence),
    delivery,
    () => (liveSession && sessions.get(sessionId) === liveSession ? liveSession : null),
    (message) => startup.accept(claudeStartupResultError(message)),
    () => cliOwner
  )
  const contextActivity = translator?.contextActivity ?? 0
  const recordTurnEnd = claudeTurnResumePointWriter(sessionId, sessions, deps)
  const observedOptions: sessionState.ClaudeSession['reportedOptions'] = {}
  const handlePluginUi = ui.claudePluginUiRecovery(delivery, () => liveSession)
  const deliver = (payload: unknown, run: () => void): void =>
    callbacks.deliver(attempt, sessionId, run, payload)
  const onMessage = (message: Record<string, unknown>): void => {
    if (
      attempt.cancelled ||
      ui.ignoresClaudeRetiredConnection(liveSession, sessions.get(sessionId), exits.get(sessionId))
    ) {
      return
    }
    const init = proof.readClaudeInit(message)
    if (!acceptsClaudeAcquisitionMessage(message, launched, initProof) || handlePluginUi(message)) {
      return
    }
    launched?.reportUsage?.(message)
    if (message.type === 'system' && message.subtype === 'init' && isRootClaudeFrame(message)) {
      // Not from the startup proof: a SessionStart hook can settle it first, and a reload changes the list.
      if (Array.isArray(message.plugins)) {
        rootPlugins = message.plugins
        if (liveSession) {
          liveSession.initialization.plugins = rootPlugins
        }
      }
      firstRootInit ??= {
        permissionMode: proof.readClaudeFrameString(message, 'permissionMode')
      }
      observeClaudeRootInit(liveSession, firstRootInit)
    }
    const permissionChanged = proof.observeClaudeReportedPermissionMode(observedOptions, message)
    const modelReport = observations.observeClaudeFrameModels(liveSession, message, init?.model)
    if (init) {
      initProof.resolve(init)
      if (liveSession) {
        liveSession.capabilities = proof.readClaudeCapabilities(
          liveSession.capabilities,
          init.message
        )
      }
    }
    observedLeafUuid = readClaudeTranscriptEntryUuid(message) ?? observedLeafUuid
    const leafAtFrame = observedLeafUuid
    const idle = claudeSessionStateEndsTurn(message)
    if (liveSession) {
      liveSession.leafUuid = observedLeafUuid
      observations.observeClaudeSessionFrameFacts(liveSession, message)
      if (idle && sessions.get(sessionId) === liveSession) {
        settleClaudeTurnEndWaiters(liveSession)
      }
    }
    const commandAnswer =
      liveSession && (idle || (message.type === 'result' && isRootClaudeFrame(message)))
        ? replay.claudeCommandAnswer(liveSession, message)
        : undefined
    // Publish the echoed turn before settling its send to avoid transient idle status.
    const settlements: ClaudeLateDispatchOutcome[] = []
    const turnOrigin = liveSession
      ? replay.resolveClaudeReplayTurn(liveSession, message, (settlement) =>
          settlements.push(settlement)
        )
      : null
    // After the replay above, so a command this result settles counts as ended.
    if (liveSession && message.type === 'result' && sessions.get(sessionId) === liveSession) {
      reportClaudeOptions(liveSession, sessions, input, deps.requestTimeoutMs, attempt, callbacks)
    }
    const startsTurn = turnOrigin !== null
    // Use host time for turn endpoints; provider timestamps may use a different clock.
    const observedAt =
      startsTurn || message.type === 'result' ? { observedAt: deps.now?.() ?? Date.now() } : {}
    const requestedAt = turnOrigin?.requestedAt
    const sendFacts = claudeFrameSendFacts(liveSession, message, startsTurn)
    replay.withClaudeReplaySettlements(
      liveSession,
      settlements,
      () =>
        deliver(message, () => {
          if (liveSession && (modelReport || permissionChanged)) {
            callbacks.emit(liveSession, input.events, {
              type: 'options-reported',
              sessionId,
              fence: liveSession.fence,
              acquisitionGeneration: liveSession.acquisitionGeneration,
              reportedOptions: {
                ...modelReport,
                reportedPermissionMode: observedOptions.reportedPermissionMode
              }
            })
          }
          callbacks.emit(liveSession, input.events, {
            type: 'message',
            sessionId,
            message,
            ...(startsTurn ? { startsTurn: true } : {}),
            ...(requestedAt === null || requestedAt === undefined ? {} : { requestedAt }),
            ...(turnOrigin?.clientMessageId ? { clientMessageId: turnOrigin.clientMessageId } : {}),
            ...sendFacts,
            ...(commandAnswer && { commandAnswer }),
            ...observedAt
          })
          // Final snapshots and the turn settlement must reach the journal before its leaf can move.
          recordTurnEnd(liveSession, message, leafAtFrame)
        }),
      (settlement) => deps.onDispatchSettledLate?.({ sessionId, ...settlement })
    )
  }
  const emit = (event: Parameters<typeof callbacks.emit>[2]): void =>
    deliver(event, () => callbacks.emit(liveSession, input.events, event))

  try {
    const launch = await resolveClaudeAcquisitionLaunch({ ...args, previous, attempt })
    launched = withClaudeAcquisitionUsage(input, deps.bindAccountRateLimits, launch)
    const permissions = claudeLaunchPermissions({ sessionId, prompts, emit }, launch, () =>
      liveSession ? claudeBypassRefused(liveSession) : false
    )
    naming?.launch(launch)
    attempt.launch = launch
    observedLeafUuid = launch.resumeLeafUuid
    const openChat = claudeChatConnectionOpener(sessionId, deps.openConnection, launch)
    const connection = await withAgentSessionCreatePhase('spawn', input.recordPhase, () =>
      openChat(
        {
          pathToClaudeCodeExecutable: launch.pathToClaudeCodeExecutable,
          // Again after the waits: a team rule can arrive while the launch resolves.
          prefixArgs:
            launch.prefixArgs &&
            withoutBlockedFullAccessWords(
              'claude',
              [...launch.prefixArgs],
              launch.configuredProgram
            ),
          options: allowedClaudeLaunchOptions(launch.options),
          cwd: launch.cwd,
          env: withClaudeConfigDirEnv(launch.env, launch.claudeConfigDir),
          ...(launch.beforeSpawn ? { beforeSpawn: launch.beforeSpawn } : {}),
          ...(launch.envToDelete ? { envToDelete: launch.envToDelete } : {})
        },
        {
          onMessage,
          ...withoutKeptClaudeUsage(permissions.handlers, launched),
          onFault: (error) => {
            // Its last output still drains; a send must already wait for the next agent.
            if (providerExitObserved(error)) {
              // The receipt's reader takes the ending at once.
              callbacks.recordExitEnding(sessionId, attempt, error)
              input.events?.observeRootExit?.()
            }
            childFailed(error)
          },
          onExit: permissions.closeThen((error, exit) => {
            if (exit?.expected) {
              naming?.failed()
              callbacks.finishClose(sessionId, attempt)
              return
            }
            childFailed(...startupExit.claudeStartupExit(error, attempt, input.events))
            if (exits.get(sessionId)?.connection === attempt.connection) {
              callbacks.finishClose(sessionId, attempt)
            } else {
              callbacks.handleExit(sessionId, attempt, error)
            }
          })
        }
      )
    )
    attempt.connection = connection
    // A kept agent never ran this launch's command.
    if (!keptClaudeAgentRelay(connection)) {
      void launchedAgentCliOwner({
        command: launch.pathToClaudeCodeExecutable,
        prefixArgs: launch.prefixArgs,
        custom: launch.configuredProgram !== undefined
      }).then((owner) => (cliOwner = owner))
    }
    naming?.attach(connection)
    unbindReadingControl = journal.bindClaudeConnectionJournalControls(
      input.events,
      connection,
      translator,
      deps.now ? { now: deps.now } : {},
      attempt.delivery
    )
    acquisitions.assertCurrent(sessionId, attempt)
    await connection.spawned
    if (connection.pid === undefined) {
      await initProof.promise
    }
    const process = await claudeProcessIdentity(
      { ...input, pid: connection.pid },
      deps.readProcessStartTime
    ).catch(async (error: unknown) => {
      throw await awaitClaudeAcquisitionFailure(
        connection,
        () => childEnded,
        () => asClaudeError(error)
      )
    })
    if (input.targetAccount) {
      await verifyClaudeTargetAuth(connection, initProof, deps.requestTimeoutMs)
    }
    acquisitions.assertCurrent(sessionId, attempt)
    if (connection.closed) {
      throw await awaitClaudeAcquisitionFailure(
        connection,
        () => childEnded,
        () => new Error(`claude stream-json for session ${sessionId} exited while being acquired`)
      )
    }
    const { session, acquisition } = publication.createClaudeSessionPublication({
      connection,
      launch,
      request: input,
      deps,
      leafUuid: observedLeafUuid,
      prompts,
      translator,
      delivery: attempt.delivery,
      ...(unbindReadingControl ? { unbindReadingControl } : {}),
      process,
      initialization: {
        proof: initProof,
        contextActivity,
        onLateRefusal: (error) => callbacks.handleExit(sessionId, attempt, error),
        startup,
        emit,
        naming
      }
    })
    session.reportedOptions = observedOptions
    liveSession = session
    reportClaudeSystemDefaultSignIn(input, session)
    reportClaudeHeldSends(session, () => deps.onHeldSendsChanged?.({ sessionId }))
    session.firstRootInit = firstRootInit
    session.initialization.plugins = rootPlugins
    session.orderedPermissionMode = permissions.orderedMode
    session.liveFullAccess = permissions.liveFullAccess
    adoptClaudeStructuredSpawnOptions(session, {
      ...launch.savedOptions,
      sdkOptions: launch.options
    })
    acquisitions.deleteIfCurrent(sessionId, attempt)
    await publication.publishClaudeSessionAttempt({
      sessionId,
      session,
      attempt,
      callbacks,
      sessions,
      exits,
      recordPhase: input.recordPhase,
      ...(input.events?.snapshotCurrent ? { snapshotCurrent: input.events.snapshotCurrent } : {})
    })
    noteClaudeFolderUntrusted(session)
    return acquisition
  } catch (error) {
    attempt.delivery.dispose()
    unbindReadingControl?.()
    throw await resolveClaudeAcquisitionError({
      error: await startupExit.claudeStartupError(error, attempt),
      sessionId,
      sessions,
      attempt,
      translator,
      prompts,
      releaseAcquisition: () => acquisitions.deleteIfCurrent(sessionId, attempt)
    })
  } finally {
    attempt.finish()
  }
}
