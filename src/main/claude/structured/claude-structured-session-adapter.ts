import { withInputOffer } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import { dispatchClaudeCommand } from './turns/claude-structured-command-dispatch'
import { isKillDeliveredExitReceipt } from './lifecycle/claude-kill-delivered-exit-receipt'
import * as mcpSkills from './mcp-skills/claude-mcp-skill-session'
import { claudeAcquireFailure } from '../sdk-transport/claude-startup-failure'
import { createClaudeMcpApps } from './mcp-apps/claude-mcp-apps'
import { claudeStartPublication, openClaudeStart } from './startup/claude-structured-start-ending'
import { AgentSessionStartEndings } from '../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'
import type {
  StructuredAgentSessionAcquireInput,
  StructuredAgentSessionAdapter
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import * as controlActions from './turns/claude-structured-control-actions'
import { claudeHoldsDispatch } from './turns/claude-command-lifecycle'
import * as liveChild from './lifecycle/claude-live-child-reads'
import * as acquisitionRelease from './lifecycle/claude-structured-acquisition-release'
import { acquireClaudeSession } from './lifecycle/claude-structured-session-acquisition'
import { supportsClaudeStructuredLocation } from './launch/claude-structured-location-support'
import * as claudeOptions from './launch/claude-structured-options'
import { dispatchClaudeMessage } from './launch/claude-structured-message-options'
import { readClaudeStructuredSessionOptions } from './launch/claude-structured-session-options'
import * as claudeState from './claude-structured-session-state'
import type { ClaudeStructuredSessionEvent } from './lifecycle/claude-structured-session-event'
import { closeAllClaudeSessions } from './lifecycle/claude-structured-session-close'
import { claudeStoppedRequestEndWait } from './turns/claude-request-end-wait'
import * as claudeExit from './lifecycle/claude-structured-session-exit-lifecycle'
import { ClaudeChildWorkPublisher } from './lifecycle/claude-child-work-publisher'
import * as eventDelivery from './lifecycle/claude-structured-event-delivery'
import {
  answerClaudeStructuredPrompt,
  cancelClaudeStructuredTurn,
  dismissClaudeStructuredPrompt,
  settleClaudePromptFreeingChild
} from './journal/claude-structured-prompt-ownership'
import { claudePromptCancelRoute } from './journal/claude-structured-prompt-replies'
import { claudeForkForRewind } from '../transcripts/claude-rewind-fork'
import { copyClaudeConversation } from '../transcripts/claude-conversation-copy'
import * as claudeGoneRun from '../transcripts/claude-gone-run-catch-up'
import { createClaudeAtRestHistoryReconciler } from '../transcripts/claude-at-rest-history'
import { ClaudeConversationNaming } from '../conversation-naming/claude-conversation-naming'
import { syncClaudePromptSuggestionPause } from './claude-prompt-suggestion-pause'
import { ClaudePromptSuggestionReaders } from './claude-prompt-suggestion-readers'
import * as keptPermission from '../relay/claude-kept-permission'

export class ClaudeStructuredSessionAdapter implements StructuredAgentSessionAdapter {
  private readonly sessions = new Map<string, claudeState.ClaudeSession>()
  private readonly acquisitions = new claudeState.ClaudeAcquisitionRegistry()
  private readonly exits = new Map<string, claudeState.ClaudeSessionExit>()
  private readonly settledExitErrors = new Map<string, Error>()
  private readonly endings = new AgentSessionStartEndings()
  private readonly pendingBackgroundWrites = new Set<Promise<void>>()
  private readonly exitLifecycle: claudeExit.ClaudeExitLifecycle
  private readonly naming: ClaudeConversationNaming | undefined
  private readonly suggestionReaders = new ClaudePromptSuggestionReaders(
    () => this.deps.now?.() ?? Date.now()
  )
  private readonly childWork: ClaudeChildWorkPublisher
  private readonly atRestHistory = createClaudeAtRestHistoryReconciler()

  constructor(private readonly deps: claudeState.ClaudeStructuredSessionAdapterDeps) {
    const { namingInputs: snapshot, requestTimeoutMs: timeoutMs } = deps
    this.childWork = new ClaudeChildWorkPublisher(deps, (id) => this.sessions.get(id))
    this.naming = snapshot && new ClaudeConversationNaming({ snapshot, timeoutMs })
    this.atRestCommands = deps.atRestCommands
    this.exitLifecycle = {
      sessions: this.sessions,
      exits: this.exits,
      settledExitErrors: this.settledExitErrors,
      endings: this.endings,
      deps,
      trackBackgroundWrite: this.trackBackgroundWrite,
      emit: (session, event) => this.emit(session, event)
    }
  }

  supportsLocation = supportsClaudeStructuredLocation

  acquire = (input: StructuredAgentSessionAcquireInput) => {
    this.atRestHistory.forget(input.identity.sessionId)
    this.settledExitErrors.delete(input.identity.sessionId)
    this.endings.retire(input.identity.sessionId)
    const record = this.deps.namingRecord?.(input.identity.sessionId)
    const naming = this.naming?.acquire(input, record)
    const start = claudeStartPublication(this.sessions, this.endings, input.identity.sessionId)
    return acquireClaudeSession({
      input,
      deps: this.deps,
      sessions: this.sessions,
      acquisitions: this.acquisitions,
      exits: this.exits,
      ...(naming ? { naming } : {}),
      callbacks: {
        publish: start.publish,
        deliver: (attempt, sessionId, event, payload) =>
          eventDelivery.deliverClaudeConnectionEvent(
            this.sessions,
            this.exits,
            attempt,
            sessionId,
            event,
            payload
          ),
        emit: (session, _events, event) => this.emit(session, event),
        recordExitEnding: (sessionId, attempt, error) =>
          claudeExit.recordClaudeExitEnding(this.exitLifecycle, sessionId, attempt, error),
        handleExit: (sessionId, attempt, error) =>
          claudeExit.observeClaudeSessionExit(this.exitLifecycle, sessionId, attempt, error),
        finishClose: (sessionId, attempt) =>
          claudeExit.finishClaudeCloseAfterExit(this.exitLifecycle, {
            closeExit: (id) => this.releaseProviderSession({ sessionId: id }),
            sessionId,
            connection: attempt.connection,
            afterClose: (close) => this.afterClose(sessionId, close)
          }),
        trackBackgroundWrite: this.trackBackgroundWrite,
        settleExit: (sessionId, exit) =>
          claudeExit.settleClaudeUnexpectedExit(this.exitLifecycle, sessionId, exit),
        promptSuggestionsRead: (id) => this.suggestionReaders.readsLaunch(id)
      }
    }).catch((error: unknown) => {
      start.failed()
      naming?.failed()
      throw claudeAcquireFailure(error)
    })
  }

  promptSuggestionReaderExpected = (id: string) => this.suggestionReaders.createdByReader(id)

  promptSuggestionInterestChanged(sessionId: string, wanted: boolean): void {
    this.suggestionReaders.setSubscribed(sessionId, wanted)
    const session = this.sessions.get(sessionId)
    if (session) {
      syncClaudePromptSuggestionPause(session, wanted)
    }
  }

  /** Await exit publication after cleanup/cursor writes; unproven exits stay indexed for retry. */
  drainObservedExits = (): Promise<void> => claudeExit.drainClaudeObservedExits(this.exits)
  drainPendingWrites = () =>
    claudeExit.drainClaudePendingWrites(this.pendingBackgroundWrites, this.exits)
  private trackBackgroundWrite = (write: Promise<void>) =>
    claudeExit.trackClaudeBackgroundWrite(this.pendingBackgroundWrites, write)

  private emit(
    session: claudeState.ClaudeSession | null,
    event: ClaudeStructuredSessionEvent
  ): void {
    eventDelivery.emitClaudeStructuredSessionEvent({
      session,
      event,
      deps: this.deps,
      publishChildWork: (id, child, message) => this.publishChildWork(id, child, message)
    })
  }

  private publishChildWork(
    sessionId: string,
    session: claudeState.ClaudeSession | null | undefined = this.sessions.get(sessionId),
    message: Record<string, unknown> | null = null
  ): void {
    this.childWork.publish(sessionId, session, message)
  }

  bindPromptItemId = (sessionId: string, journalItemId: string, promptKey: string): void =>
    this.sessions.get(sessionId)?.prompts.bindJournalItemId(journalItemId, promptKey)

  dispatch: StructuredAgentSessionAdapter['dispatch'] = withInputOffer((input) =>
    dispatchClaudeMessage(this.session(input.sessionId), input, {
      ...this.deps,
      onModelSwitched: this.modelSwitchReport(input.sessionId)
    })
  )
  private modelSwitchReport = (id: string) =>
    claudeOptions.claudeModelSwitchReport(this.sessions, id, this.emit.bind(this))

  forkForRewind = claudeForkForRewind
  copyConversation: NonNullable<StructuredAgentSessionAdapter['copyConversation']> = async (
    input
  ) => copyClaudeConversation(input, (await this.deps.resolveLaunchEnv?.()) ?? {})
  catchUpGoneRun = claudeGoneRun.catchUpClaudeGoneRun
  proveGoneRunUsageLimit = claudeGoneRun.proveClaudeGoneRunUsageLimit
  proveExternalHistoryAdvance = this.atRestHistory.proveAdvance
  reconcileAtRestHistory = this.atRestHistory.reconcile
  forgetAtRestHistory = this.atRestHistory.forget
  stopProviderNaming = (): void => this.naming?.stop()
  nameProviderConversation: StructuredAgentSessionAdapter['nameProviderConversation'] = (input) =>
    this.naming?.accept(input)
  compact: NonNullable<StructuredAgentSessionAdapter['compact']> = (input) =>
    dispatchClaudeCommand(this.session(input.sessionId), input.command)

  cancelTurn: StructuredAgentSessionAdapter['cancelTurn'] = (request) =>
    cancelClaudeStructuredTurn({
      request,
      sessions: this.sessions,
      onDispatchSettledLate: (settlement) =>
        this.deps.onDispatchSettledLate?.({ sessionId: request.sessionId, ...settlement }),
      ...(this.deps.requestTimeoutMs === undefined ? {} : { timeoutMs: this.deps.requestTimeoutMs })
    })
  interruptTurn: NonNullable<StructuredAgentSessionAdapter['interruptTurn']> = (request) =>
    controlActions.interruptClaudeTurnOnly(request, this.sessions, this.deps.requestTimeoutMs)
  awaitStoppedRequestEnd = claudeStoppedRequestEndWait(this.sessions)
  routePromptCancel = claudePromptCancelRoute(this.sessions)
  dismissPrompt: NonNullable<StructuredAgentSessionAdapter['dismissPrompt']> = (request) =>
    settleClaudePromptFreeingChild(this.asker(request), dismissClaudeStructuredPrompt)
  private asker = <R extends { sessionId: string }>(request: R) => ({
    request,
    sessions: this.sessions,
    free: () => this.publishChildWork(request.sessionId)
  })
  stopBackgroundTasks: NonNullable<StructuredAgentSessionAdapter['stopBackgroundTasks']> = async (
    input
  ) =>
    controlActions.stopCurrentClaudeBackgroundTasks({
      ...input,
      sessions: this.sessions,
      session: this.session(input.sessionId),
      timeoutMs: this.deps.requestTimeoutMs
    })
  backgroundTaskStops = controlActions.claudeBackgroundTaskStops(this.sessions)
  awaitsSchedule = controlActions.claudeAwaitsScheduleOf(this.sessions)
  relayOpenWork = controlActions.claudeRelayOpenWorkOf(this.sessions)
  readCommands = (id: string) => mcpSkills.claudeSessionCommands(this.sessions.get(id))
  refreshCommands = (id: string) => mcpSkills.refreshClaudeMcpSkills(this.sessions.get(id))
  manageMcp: NonNullable<StructuredAgentSessionAdapter['manageMcp']> = (record, operation) =>
    mcpSkills.manageClaudeMcpWithSkills(this.sessions, record.sessionId, operation)
  readonly mcpApps = createClaudeMcpApps(this.sessions)
  readonly atRestCommands: claudeState.ClaudeStructuredSessionAdapterDeps['atRestCommands']
  holdsDispatch = (sessionId: string): boolean => claudeHoldsDispatch(this.sessions.get(sessionId))
  requiresModelTransitionRestart = claudeOptions.claudeModelTransitionRestart(this.sessions)
  permissionModeRequiresAcquisition = keptPermission.requiresAcquisition(this.sessions)
  newerCliInstalled = async (sessionId: string): Promise<boolean> => {
    const session = this.sessions.get(sessionId)
    return (
      !session ||
      !this.deps.newerCli ||
      this.deps.newerCli.check({
        sessionId,
        generation: session.acquisitionGeneration,
        version: session.translator?.cliVersion ?? null,
        cwd: session.initialization.cwd
      })
    )
  }
  noteCliUpdated = (): void => this.deps.newerCli?.noteUpdated()
  keptLaunchOutgrown = keptPermission.launchOutgrown(this.sessions)
  applyPermissionMode = keptPermission.applyLive(this.sessions, () => this.deps.requestTimeoutMs)
  permissionPickedWhileStarting = keptPermission.pickedWhileStarting(this.sessions)
  runningPermissionMode = keptPermission.runningMode(this.sessions)
  permissionModeRefusedByPolicy = keptPermission.refusedByPolicy(this.sessions)
  liveTurnId = (id: string) => this.sessions.get(id)?.translator?.currentTurnId
  promptCacheClock = (id: string) => this.sessions.get(id)?.translator?.promptCache.current ?? null
  heldSends = liveChild.claudeHeldSendsOf(this.sessions, this.exits, this.settledExitErrors)
  readOwnTitle = liveChild.claudeOwnTitleOf(this.sessions)
  holdsLiveProviderProcess = liveChild.claudeHoldsLiveProviderProcess(this.sessions)
  answerPrompt: StructuredAgentSessionAdapter['answerPrompt'] = (request) =>
    settleClaudePromptFreeingChild(this.asker(request), answerClaudeStructuredPrompt)
  setOption: StructuredAgentSessionAdapter['setOption'] = (input) =>
    claudeOptions.setClaudeStructuredSessionOption(
      this.session(input.sessionId),
      input,
      this.deps.requestTimeoutMs,
      this.modelSwitchReport(input.sessionId)
    )
  open: NonNullable<StructuredAgentSessionAdapter['open']> = (request) =>
    openClaudeStart({
      request,
      sessions: this.sessions,
      exits: this.exits,
      endings: this.endings,
      deps: this.deps,
      emit: (session, event) => this.emit(session, event),
      promptSuggestionsWanted: (sessionId) => this.suggestionReaders.subscribedTo(sessionId),
      publishChildWork: this.publishChildWork.bind(this)
    })
  noteModelPick = (input: { sessionId: string; fence: number }) =>
    claudeOptions.noteClaudeModelPick(this.sessions, input, this.emit.bind(this))
  readOptions = (input: { sessionId: string; fence: number }) =>
    readClaudeStructuredSessionOptions(this.session(input.sessionId))
  releaseAcquisition = (input: acquisitionRelease.ClaudeReleaseRequest): Promise<boolean> => {
    this.endings.retire(input.sessionId)
    return this.afterClose(input.sessionId, () => this.releaseProviderSession(input))
  }
  acknowledgeSessionRelease = (sessionId: string): void =>
    void this.settledExitErrors.delete(sessionId)
  startupEnding = (sessionId: string, generation: string) => this.endings.get(sessionId, generation)
  retireStartup = (id: string, generation: string) => this.endings.retire(id, generation)
  hasOwnedAcquisition = (sessionId: string): boolean =>
    this.acquisitions.get(sessionId) !== undefined ||
    this.sessions.has(sessionId) ||
    this.exits.has(sessionId)

  /** A close clears the session's tasks outside `emit`; its ending still reaches the host. */
  private async afterClose(sessionId: string, close: () => Promise<boolean>): Promise<boolean> {
    this.childWork.close(sessionId)
    const session = this.sessions.get(sessionId)
    try {
      const closed = await close()
      const receipt = this.settledExitErrors.get(sessionId)
      if (closed && isKillDeliveredExitReceipt(receipt)) {
        throw receipt
      }
      return closed
    } finally {
      this.publishChildWork(sessionId, session)
    }
  }

  private releaseProviderSession = (
    request: acquisitionRelease.ClaudeReleaseRequest
  ): Promise<boolean> =>
    acquisitionRelease.releaseClaudeAcquisition({
      ...request,
      sessions: this.sessions,
      acquisitions: this.acquisitions,
      exits: this.exits,
      settledExitErrors: this.settledExitErrors,
      trackBackgroundWrite: this.trackBackgroundWrite,
      onExitProven: (sessionId, exit) =>
        claudeExit.settleClaudeUnexpectedExit(this.exitLifecycle, sessionId, exit),
      ...this.deps
    })

  closeSession: NonNullable<StructuredAgentSessionAdapter['closeSession']> = (
    id,
    observe,
    options
  ) => {
    const connection =
      options?.forMove &&
      observe &&
      (this.sessions.get(id)?.connection ?? this.acquisitions.get(id)?.connection)
    return this.releaseAcquisition({ sessionId: id, closeOptions: options }).finally(() => {
      if (connection && observe) {
        const { root, tree, outcomeLost } = connection.exitVerdict
        observe({ root, workload: tree, ...(outcomeLost ? { outcomeLost } : {}) })
      }
      if (!isKillDeliveredExitReceipt(this.settledExitErrors.get(id))) {
        this.settledExitErrors.delete(id)
      }
    })
  }

  closeAll = (): Promise<void> => {
    this.deps.newerCli?.dispose()
    this.endings.clear()
    this.childWork.closeAll()
    this.atRestHistory.clear()
    return closeAllClaudeSessions({
      sessions: this.sessions,
      acquisitions: this.acquisitions,
      exits: this.exits,
      closeSession: this.closeSession,
      closeExit: (sessionId) => this.releaseAcquisition({ sessionId })
    })
  }

  private session = (id: string) => claudeExit.liveClaudeSession(this.exitLifecycle, id)
}
