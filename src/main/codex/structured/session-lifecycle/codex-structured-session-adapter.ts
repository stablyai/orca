import { withInputOffer } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import { CodexSharedServerLease } from '../../app-server/shared-servers/codex-shared-server-lease'
import { mapSettledWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import type { AgentSessionCloseObserver } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-stop'
import * as codexGoneRun from '../threads/codex-gone-run-catch-up'
import { createCodexMcpApps } from '../mcp-apps/codex-mcp-apps'
import { copyCodexConversation } from '../../codex-conversation-copy'
import { readCodexSessionAccountUsage } from './codex-session-account-usage'
import { manageCodexSessionMcp } from './codex-session-mcp'
import * as permission from '../turns/codex-structured-turn-permission'
import { projectCodexSessionOptions } from '../catalog/codex-structured-service-tier'
import type { AgentSessionBackgroundTaskState } from '#shared/agent-session/background-tasks/agent-session-background-task-wire'
import type { StructuredAgentSessionAdapter as SessionAdapter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { CodexJournalTranslationAdmission } from '../journal/codex-structured-journal-contracts'
import { dispatchCodexTurn } from '../turns/codex-structured-turn-start'
import { isCodexTurnOptionKey } from '../turns/codex-turn-option-keys'
import { isNativeLocalLocation as supportsCodexStructuredLocation } from '#shared/execution-host/execution-host'
import { CodexStructuredSessionTeardown } from './codex-structured-session-teardown'
import * as opt from '../catalog/codex-structured-session-options'
import { CODEX_SKILLS_CHANGED_METHOD } from '../catalog/codex-skill-list'
import * as messageOptions from '../turns/codex-structured-message-options'
import * as sessionState from './codex-structured-session-state'
import * as ev from './codex-structured-provider-events'
import { createCodexStructuredNotificationRetry } from './codex-structured-notification-retry'
import type { CodexAcquisitionEvent } from '../acquisition/codex-structured-acquisition-window'
import { acquireCodexStructuredSession } from '../acquisition/codex-structured-session-acquire'
import * as requestEndWait from '../turns/codex-request-end-wait'
import { changeCodexThreadGoalWithSettings } from '../threads/codex-structured-thread-goal'
import {
  listCodexThreadBackgroundTerminals,
  recheckIdleCodexBackgroundCommands,
  runCodexBackgroundWorkProbes
} from '../background-work/codex-background-terminals'
import * as backgroundStops from '../background-work/codex-background-task-stops'
import * as prompts from '../prompts/codex-structured-prompt-ownership'
import { renameCodexProviderSession } from './codex-provider-session-rename'
import { createCodexAtRestHistory } from './codex-session-history-refresh'
import { approveCodexAutoReviewDenial } from './codex-auto-review-approval'
import * as codexRewind from '../threads/codex-structured-rewind'
import { codexQueueBoundaryState } from '../turns/codex-goal-turn'
import * as turnEnd from '../turns/codex-structured-turn-end-settlement'
import { codexAcquireFailure } from '../../app-server/codex-startup-outcome'
import { codexSessionLaunchOutgrown } from '../launch/codex-background-compaction'
import { openCodexStart, recoverCodexRewindAtStart } from './codex-structured-start-verdict'
import { CodexComposerPredictions } from '../turns/codex-composer-predictions'
import { codexHoldsLiveProviderProcess } from './codex-live-provider-process'
import { prepareCodexSessionDelete } from './codex-structured-session-close'
import * as cliFreshness from '../launch/codex-launched-cli-freshness'
import {
  isCodexSessionAuthRetired,
  isCodexSessionAuthSwitched
} from '../launch/codex-auth-retirement'

export class CodexStructuredSessionAdapter implements SessionAdapter {
  private readonly sessions = new Map<string, sessionState.CodexSession>()
  private readonly acquisitions = new sessionState.CodexAcquisitionRegistry()
  private readonly notificationRetries: ReturnType<typeof createCodexStructuredNotificationRetry>
  private readonly teardown: CodexStructuredSessionTeardown
  private readonly predictions = new CodexComposerPredictions(this.sessions, () => this.deps)

  constructor(private readonly deps: sessionState.CodexStructuredSessionAdapterDeps) {
    this.atRestCommands = deps.atRestCommands
    if (deps.providerInvocation) {
      const history = createCodexAtRestHistory(deps.providerInvocation)
      this.reconcileAtRestHistory = history.reconcile
      this.forgetAtRestHistory = history.forget
    }
    this.notificationRetries = createCodexStructuredNotificationRetry({
      sessionFor: (sessionId) => this.sessions.get(sessionId),
      translate: (sessionId, session, method, params, observedAt, dispatchSequenceAtReceipt) =>
        ev.translateCodexNotification({
          sessionId,
          session,
          method,
          params,
          observedAt,
          dispatchSequenceAtReceipt,
          emit: (current, event) => this.emit(current, event)
        })
    })
    this.teardown = new CodexStructuredSessionTeardown({
      sessions: this.sessions,
      acquisitions: this.acquisitions,
      ...(deps.onEvent ? { onEvent: deps.onEvent } : {}),
      ...(deps.logger ? { logger: deps.logger } : {}),
      forgetNotificationRetries: (sessionId) => this.notificationRetries.clear(sessionId, null),
      forgetMcpSignIn: (sessionId) => this.manageMcp.forget(sessionId)
    })
  }

  copyConversation: NonNullable<SessionAdapter['copyConversation']> = (input) =>
    copyCodexConversation(input, this.deps.providerInvocation)
  readAccountUsage = readCodexSessionAccountUsage(this.sessions, () => this.deps.providerInvocation)
  manageMcp = manageCodexSessionMcp(
    this.sessions,
    () => this.deps.providerInvocation,
    (id) => this.acquisitions.get(id) !== undefined
  )
  approveAutoReviewDenial = approveCodexAutoReviewDenial(this.sessions)
  readonly mcpApps = createCodexMcpApps(this.sessions)

  supportsLocation = supportsCodexStructuredLocation
  catchUpGoneRun = codexGoneRun.catchUpCodexGoneRun
  proveGoneRunUsageLimit = codexGoneRun.proveCodexGoneRunUsageLimit

  readCommands = (id: string) => this.sessions.get(id)?.skillReport?.read()

  commandsPending = (id: string, includeRecovery?: boolean) =>
    this.sessions.get(id)?.skillReport?.pending(includeRecovery)
  refreshCommands = async (id: string) => this.sessions.get(id)?.skillReport?.refreshMenu()

  readonly atRestCommands: sessionState.CodexStructuredSessionAdapterDeps['atRestCommands']

  readonly reconcileAtRestHistory?: SessionAdapter['reconcileAtRestHistory']
  readonly forgetAtRestHistory?: SessionAdapter['forgetAtRestHistory']

  renameProviderSession: NonNullable<SessionAdapter['renameProviderSession']> = (input) =>
    renameCodexProviderSession({
      ...input,
      session: this.sessions.get(input.record.sessionId),
      invocation: this.deps.providerInvocation
    })

  permissionModeRequiresAcquisition = permission.codexNativeResumeRequirement(this.sessions)
  runningPermissionMode = permission.codexRunningPermissionMode(this.sessions)

  settlePermissionTransition = permission.createCodexPermissionTransition(this.sessions, this)

  acquire: SessionAdapter['acquire'] = (input) =>
    acquireCodexStructuredSession({
      input,
      deps: this.deps,
      sessions: this.sessions,
      acquisitions: this.acquisitions,
      notificationRetries: this.notificationRetries,
      deliver: (acquisition, sessionId, event, retainedBytes) =>
        this.deliver(acquisition, sessionId, event, retainedBytes),
      handleServerRequest: (id, req) =>
        ev.deliverCodexServerRequest(id, this.sessions.get(id), req, (s, e) => this.emit(s, e)),
      handleUnhandledFrame: (id, kind, payload) =>
        ev.deliverCodexUnhandledFrame(id, this.sessions.get(id), kind, payload, (s, e) =>
          this.emit(s, e)
        ),
      forceCloseUnexpected: (sessionId, fence, acquisitionGeneration, reason) =>
        this.teardown.forceCloseUnexpected(sessionId, fence, acquisitionGeneration, reason)
    }).catch((error: unknown) => {
      throw codexAcquireFailure(error)
    })

  open: SessionAdapter['open'] = (input) => openCodexStart(this.acquisitions, input)

  promptSuggestionInterestChanged = this.predictions.interestChanged

  /** Buffers pre-publication events and drops events from superseded children. */
  private deliver(
    acquisition: sessionState.CodexAcquisitionAttempt['window'],
    sessionId: string,
    event: CodexAcquisitionEvent,
    retainedBytes?: number
  ): void {
    if (acquisition.buffer(event, retainedBytes)) {
      return
    }
    if (this.sessions.get(sessionId)?.connection === acquisition.connection) {
      event()
    } else if (acquisition.isOverflowed) {
      // Overflow fails acquisition; close the child so callers can retry. A kept run rebuilt from
      // Codex goes on as it was instead, for the next open: closing it would stop its work.
      const relay = acquisition.connection?.relay
      void (relay?.rebuilt === true && relay.keep ? relay.keep() : acquisition.connection?.close())
    }
  }

  /** Journal first so observers never see an event ahead of its durable row. */
  private emit(
    session: sessionState.CodexSession,
    event: sessionState.CodexStructuredSessionEvent
  ): CodexJournalTranslationAdmission {
    if (event.type === 'notification') {
      turnEnd.noteCodexTurnOpened(session, event.method, event.params)
      if (event.method === CODEX_SKILLS_CHANGED_METHOD) {
        session.skillReport?.invalidate()
      }
      cliFreshness.observeCodexNotificationModelNotFound(session, event.method, event.params)
    }
    const admission = session.translator?.handle(event) ?? { accepted: true }
    if (!admission.accepted) {
      return admission
    }
    if (event.type === 'notification') {
      turnEnd.publishCodexTurnOpened(session, event, this.sessions)
      // Only an admitted turn end settles; a refused one settles on the retry that lands.
      turnEnd.settleCodexSendsInEndedTurn(session, event)
      // Child records observe refused frames only after a retry reaches the journal.
      session.backgroundTasks.observe(event, session.prompts.takeAbandonedCommands())
      // After the journal and the parent's republished row, never ahead of either.
      session.backgroundTasks.publishChildWork()
      runCodexBackgroundWorkProbes(this.sessions, event.sessionId, session, this.deps)
      this.predictions.observe(session, event)
    }
    requestEndWait.settleCodexRequestEndWaiters(session)
    this.deps.onEvent?.(event)
    return admission
  }

  /** Test-only compatibility roster; host decisions use durable child records. */
  backgroundTaskState = (sessionId: string): AgentSessionBackgroundTaskState | null | undefined =>
    this.sessions.get(sessionId)?.backgroundTasks.state

  relayOpenWork = backgroundStops.codexRelayOpenWork(this.sessions)
  reconcileStaleChildWork: NonNullable<SessionAdapter['reconcileStaleChildWork']> = (sessionId) => {
    recheckIdleCodexBackgroundCommands(this.sessions, sessionId, this.deps)
    // The answer comes later; until then the command still counts as open work.
    return false
  }
  keptLaunchOutgrown: NonNullable<SessionAdapter['keptLaunchOutgrown']> = (id, outdated, owes) =>
    codexSessionLaunchOutgrown(
      this.sessions.get(id),
      outdated,
      owes,
      this.deps.backgroundCompaction
    )
  heldSends = (id: string) => this.sessions.get(id)?.dispatchEchoes.heldSends()

  queueBoundaryState = (id: string) => codexQueueBoundaryState(this.sessions.get(id))

  holdsLiveProviderProcess = codexHoldsLiveProviderProcess(this.sessions, this.acquisitions)
  requiresCliUpgradeRestart = cliFreshness.codexCliUpgradeRestart(this.sessions)
  launchAuthRetired = (id: string) => isCodexSessionAuthRetired(this.sessions.get(id))
  launchAuthSwitched = (id: string) => isCodexSessionAuthSwitched(this.sessions.get(id))

  backgroundTaskStops: NonNullable<SessionAdapter['backgroundTaskStops']> = (sessionId) =>
    backgroundStops.codexBackgroundTaskStops(this.sessions.get(sessionId))

  stopBackgroundTasks: NonNullable<SessionAdapter['stopBackgroundTasks']> = (input) =>
    backgroundStops.stopCodexBackgroundTasks(this.sessions, input, this.deps.requestTimeoutMs)

  bindPromptItemId = (
    sessionId: string,
    journalItemId: string,
    promptKey: string,
    turnId?: string | null,
    threadId?: string
  ): void =>
    this.sessions
      .get(sessionId)
      ?.prompts.bindJournalItemId(
        journalItemId,
        threadId ?? this.session(sessionId).threadId,
        promptKey,
        turnId
      )

  dispatch = withInputOffer(async (input) => {
    const session = this.session(input.sessionId)
    session.dispatchPending = true
    try {
      const outcome = await dispatchCodexTurn(
        session,
        await messageOptions.prepareCodexMessageDispatch(
          session,
          input,
          () => this.sessions.get(input.sessionId) === session
        ),
        this.deps.requestTimeoutMs
      )
      this.deps.onEvent?.({
        type: 'options-reported',
        sessionId: input.sessionId,
        fence: session.fence,
        acquisitionGeneration: session.acquisitionGeneration,
        reportedOptions: {
          model: '',
          reportedPermissionMode: session.reportedOptions.reportedPermissionMode
        }
      })
      return outcome
    } finally {
      session.dispatchPending = false
      requestEndWait.settleCodexRequestEndWaiters(session)
    }
  })

  cancelTurn: SessionAdapter['cancelTurn'] = (request) =>
    prompts.cancelCodexStructuredTurn({
      request,
      sessions: this.sessions,
      requestTimeoutMs: this.deps.requestTimeoutMs
    })

  interruptTurn: NonNullable<SessionAdapter['interruptTurn']> = (request) =>
    prompts.interruptCodexStructuredTurn(request, this.sessions, this.deps.requestTimeoutMs)

  awaitStoppedRequestEnd = requestEndWait.codexStoppedRequestEndWait(this.sessions)

  rewindSupport: NonNullable<SessionAdapter['rewindSupport']> = (sessionId) =>
    this.teardown.hasLegacyHistory(sessionId)
      ? { supported: false, reason: 'history-not-paginated' }
      : { supported: true }

  prepareRewind: NonNullable<SessionAdapter['prepareRewind']> = (input) =>
    codexRewind.prepareCodexRewind(this.session(input.sessionId), input, this.deps.requestTimeoutMs)

  rewind: NonNullable<SessionAdapter['rewind']> = (input) =>
    codexRewind.rewindCodexSession(this.session(input.sessionId), input, this.deps.requestTimeoutMs)

  recoverRewind: NonNullable<SessionAdapter['recoverRewind']> = (input) =>
    recoverCodexRewindAtStart(this.sessions, input, this.deps.requestTimeoutMs)

  startupEnding = (id: string, generation: string) => this.acquisitions.endings.get(id, generation)
  retireStartup = (id: string, gen: string) => this.acquisitions.endings.retire(id, gen)

  compact: NonNullable<SessionAdapter['compact']> = (input) =>
    prompts.compactCodexStructuredSession(this.sessions, input, this.deps.requestTimeoutMs)

  changeThreadGoal: NonNullable<SessionAdapter['changeThreadGoal']> = (input) => {
    const session = this.session(input.sessionId)
    return changeCodexThreadGoalWithSettings(
      session,
      input,
      this.deps.requestTimeoutMs,
      () => this.sessions.get(input.sessionId) === session
    )
  }

  answerPrompt: SessionAdapter['answerPrompt'] = (request) =>
    prompts.answerCodexStructuredPrompt({ request, sessions: this.sessions })

  async setOption(
    input: Parameters<SessionAdapter['setOption']>[0]
  ): Promise<Readonly<Record<string, string>>> {
    // Legacy fastMode maps to a service tier before dispatch.
    if (!isCodexTurnOptionKey(input.key) && input.key !== 'fastMode') {
      throw new Error(`codex app-server has no thread option named ${input.key}`)
    }
    return opt.applyCodexStructuredSessionOption(
      this.session(input.sessionId),
      input.key,
      input.value
    )
  }

  readOptions = (input: { sessionId: string; fence: number }) =>
    opt.readLiveCodexSessionOptions(this.session(input.sessionId), this.deps.requestTimeoutMs)

  captureMessageSteeringInputs: NonNullable<SessionAdapter['captureMessageSteeringInputs']> = (
    input
  ) => messageOptions.readCodexMessageSteeringInputs(this.sessions.get(input.sessionId), input)

  projectOptions = (sessionId: string, options: Readonly<Record<string, string>>) =>
    projectCodexSessionOptions(this.sessions.get(sessionId), options)

  prepareChatDelete: NonNullable<SessionAdapter['prepareChatDelete']> = (id, roots) =>
    prepareCodexSessionDelete(this.sessions.get(id), roots, this.deps.requestTimeoutMs)

  closeSession: NonNullable<SessionAdapter['closeSession']> = (id, observeClose, options) =>
    options?.forMove && process.platform === 'win32'
      ? this.closeForMoveOnWindows(id, observeClose)
      : this.teardown.close(id, observeClose)

  /** A command can outlive its terminal here, and a shared server then stops listing it. An interrupted
   *  turn may also have started one Codex never reported, so only a chat at rest leaves none behind. */
  private async closeForMoveOnWindows(id: string, observeClose?: AgentSessionCloseObserver) {
    const session = this.sessions.get(id)
    const lease = session?.connection
    if (!session || !(lease instanceof CodexSharedServerLease)) {
      return this.teardown.close(id, observeClose)
    }
    const threads = [...lease.threads].filter((thread) => lease.liveThreads.has(thread))
    const lists = await mapSettledWithConcurrency(threads, 8, (thread) =>
      listCodexThreadBackgroundTerminals(lease, thread, this.deps.requestTimeoutMs)
    )
    const work = session.backgroundTasks.relayOpenWork(!!session.activeTurnIds?.size)
    const quiet =
      threads.includes(session.threadId) &&
      !session.dispatchPending &&
      !work.turn.length &&
      !work.command.length &&
      lists.every((list) => list.status === 'fulfilled' && list.value?.length === 0)
    return this.teardown.close(id, (evidence) =>
      observeClose?.(quiet ? evidence : { ...evidence, workload: 'unverifiable' })
    )
  }
  forceCloseSession: NonNullable<SessionAdapter['forceCloseSession']> = (sessionId, observeClose) =>
    this.teardown.forceClose(sessionId, observeClose)
  disposeSession: NonNullable<SessionAdapter['disposeSession']> = this.closeSession
  closeAll = (): Promise<void> => this.teardown.closeAll()
  releaseAcquisition = (input: { sessionId: string }): Promise<boolean> =>
    this.teardown.close(input.sessionId)
  acknowledgeSessionRelease = (sessionId: string): void =>
    this.teardown.acknowledgeRelease(sessionId)
  hasOwnedAcquisition = (sessionId: string): boolean =>
    this.acquisitions.get(sessionId) !== undefined || this.sessions.has(sessionId)

  private session = (id: string): sessionState.CodexSession =>
    sessionState.requireLiveCodexSession(this.sessions, id)
}
