import type { ClaudeLateDispatchOutcome } from '../claude-structured-dispatch-state'
import type { AgentSessionAcquisition } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { claudeChatConnectionOpener } from '../../relay/claude-kept-agent-connection'
import { claudeLaunchPermissions } from '../permissions/claude-structured-inbound-control'
import * as replay from '../turns/claude-replay-turn-resolution'
import { claudeFrameSendFacts } from '../turns/claude-command-lifecycle'
import { claudeSessionStateEndsTurn } from '../turns/claude-session-state-turn-over'
import { settleClaudeTurnEndWaiters } from '../turns/claude-request-end-wait'
import * as proof from '../startup/claude-structured-init-proof'
import { claudeConfigDirEnvPatch } from '../launch/claude-config-dir-pin'
import { claudeProcessIdentity } from './claude-structured-owner-identity'
import { ClaudePromptRegistry } from '../permissions/claude-prompt-registry'
import { adoptClaudeStructuredSpawnOptions } from '../launch/claude-structured-spawn-options'
import { observeClaudeFrameModels } from '../turns/claude-structured-execution-observations'
import { observeClaudeFastModeFacts } from '../launch/claude-structured-session-options'
import { reportClaudeOptions } from '../startup/claude-structured-session-publication'
import * as publication from '../startup/claude-structured-session-publication'
import type * as sessionState from '../claude-structured-session-state'
import { resolveClaudeAcquisitionError } from './claude-structured-session-close'
import * as startupExit from '../startup/claude-structured-session-startup-exit'
import { readClaudeTranscriptEntryUuid } from '../../transcripts/claude-transcript-entry-uuid'
import { claudeTurnResumePointWriter } from '../turns/claude-structured-resume-point'
import { withAgentSessionCreatePhase } from '../../../observability/agent-session-instrumentation'
import { resolveClaudeAcquisitionLaunch } from '../launch/claude-structured-acquisition-launch'
import * as journal from '../journal/claude-structured-session-journal-control'
import * as outcome from '../startup/claude-structured-startup-outcome'
import { claudeStartupResultError } from '../../sdk-transport/claude-stream-json-exit-error'
import * as ui from './claude-structured-plugin-ui-recovery'
import * as permission from '../permissions/claude-permission-startup'
import type { ClaudePermissionNoticeDedupe } from '../permissions/claude-full-access-refusal-notice'

export async function acquireClaudeSession({
  input,
  deps,
  sessions,
  acquisitions,
  exits,
  naming,
  permissionNoticeDedupe,
  callbacks
}: Omit<Parameters<typeof resolveClaudeAcquisitionLaunch>[0], 'previous' | 'attempt'> & {
  permissionNoticeDedupe?: ClaudePermissionNoticeDedupe
}): Promise<AgentSessionAcquisition> {
  const sessionId = input.identity.sessionId
  const prompts = new ClaudePromptRegistry()
  const { previous, attempt } = acquisitions.start(sessionId, prompts)
  let unbindReadingControl: (() => void) | undefined
  let liveSession: sessionState.ClaudeSession | null = null
  let firstRootInit: sessionState.ClaudeSession['actualFirstRootInit']
  let observedLeafUuid: string | null = null,
    launched: { providerSessionId: string; resumesTranscript: boolean } | null = null
  // Preserve the CLI diagnostic when SDK cleanup reports a generic error.
  let childEnded: Error | null = null
  const initProof = proof.createClaudeInitProof()
  // Owned by this acquisition alone, so a late frame cannot fail a replacement's open.
  const startup = outcome.createClaudeStartupOutcome()
  const childFailed = (error: Error, ended?: Promise<unknown>): void => {
    liveSession?.historyCatchUp?.abort()
    childEnded ??= error
    void (ended
      ? ended.then(startup.fail)
      : outcome.endsClaudeStartup(error) && startup.fail(error))
    initProof.reject(error)
  }
  const delivery = { attempt, initProof, callbacks, sessionId, sessions }
  const translator = journal.createClaudeSessionJournalTranslator(
    input.events,
    String(input.fence),
    delivery,
    () => (liveSession && sessions.get(sessionId) === liveSession ? liveSession : null),
    (message) => startup.accept(claudeStartupResultError(message))
  )
  const contextActivity = translator?.contextActivity ?? 0
  const recordTurnEnd = claudeTurnResumePointWriter(sessionId, sessions, deps)
  const observedOptions: sessionState.ClaudeSession['reportedOptions'] = {}
  const handlePluginUi = ui.claudePluginUiRecovery(delivery, () => liveSession)
  const deliver = (payload: unknown, run: () => void): void =>
    callbacks.deliver(attempt, sessionId, run, payload)
  const onMessage = (message: Record<string, unknown>): void => {
    const published = attempt.published ? liveSession : null
    const current = sessions.get(sessionId)
    const retired = ui.ignoresClaudeRetiredConnection(published, current, exits.get(sessionId))
    if (attempt.cancelled || retired) {
      return
    }
    const init = proof.readClaudeInit(message)
    if (proof.readClaudeFrameString(message, 'session_id') !== launched?.providerSessionId) {
      if (launched && proof.claudeForeignFrameRefusesStartup(message, launched)) {
        initProof.refuse()
      }
      return
    }
    if (handlePluginUi(message)) {
      return
    }
    const permissionChanged = proof.observeClaudeReportedPermissionMode(observedOptions, message)
    const rootInit = permission.readClaudeRootInit(message)
    if (rootInit) {
      firstRootInit ??= rootInit
      permission.observeClaudeRootInit(liveSession, firstRootInit)
    }
    const modelReport = observeClaudeFrameModels(liveSession, message, init?.model)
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
    if (liveSession) {
      liveSession.leafUuid = observedLeafUuid
      observeClaudeFastModeFacts(liveSession, message)
      if (message.type === 'result' && sessions.get(sessionId) === liveSession) {
        reportClaudeOptions(liveSession, sessions, input, deps.requestTimeoutMs, attempt, callbacks)
      }
      if (claudeSessionStateEndsTurn(message) && sessions.get(sessionId) === liveSession) {
        settleClaudeTurnEndWaiters(liveSession)
      }
    }
    // Publish the echoed turn before settling its send to avoid transient idle status.
    const settlements: ClaudeLateDispatchOutcome[] = []
    const turnOrigin = liveSession
      ? replay.resolveClaudeReplayTurn(liveSession, message, (settlement) =>
          settlements.push(settlement)
        )
      : null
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
    const launch = await resolveClaudeAcquisitionLaunch({
      input,
      deps,
      sessions,
      acquisitions,
      exits,
      callbacks,
      previous,
      attempt
    })
    launched = launch
    // Granted from this final launch before the connection can deliver a request.
    const permissions = claudeLaunchPermissions({ sessionId, prompts, emit }, launch)
    naming?.launch(launch)
    attempt.launch = launch
    observedLeafUuid = launch.resumeLeafUuid
    const openChat = claudeChatConnectionOpener(sessionId, deps.openConnection, launch)
    const connection = await withAgentSessionCreatePhase('spawn', input.recordPhase, () =>
      openChat(
        {
          pathToClaudeCodeExecutable: launch.pathToClaudeCodeExecutable,
          prefixArgs: launch.prefixArgs,
          options: launch.options,
          cwd: launch.cwd,
          env: {
            ...launch.env,
            // The saved account directory must override a conflicting environment overlay.
            ...claudeConfigDirEnvPatch(launch.claudeConfigDir, { env: launch.env })
          },
          ...(launch.envToDelete ? { envToDelete: launch.envToDelete } : {})
        },
        {
          onMessage,
          ...permissions.handlers,
          onFault: childFailed,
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
      // Await the spawn diagnostic instead of reporting only a missing PID.
      await initProof.promise
    }
    const process = await claudeProcessIdentity(
      { ...input, pid: connection.pid },
      deps.readProcessStartTime
    ).catch((error: unknown) => {
      throw childEnded ?? error
    })
    acquisitions.assertCurrent(sessionId, attempt)
    if (connection.closed) {
      throw (
        childEnded ??
        new Error(`claude stream-json for session ${sessionId} exited while being acquired`)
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
    session.orderedPermissionMode = permissions.orderedMode
    session.liveFullAccess = permissions.liveFullAccess
    session.permissionNoticeDedupe = permissionNoticeDedupe
    adoptClaudeStructuredSpawnOptions(session, {
      ...launch.savedOptions,
      sdkOptions: launch.options
    })
    permission.adoptClaudeLaunchRootInit(session, firstRootInit)
    liveSession = session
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
