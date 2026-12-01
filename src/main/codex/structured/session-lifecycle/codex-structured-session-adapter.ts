import { copyCodexConversation } from '../../codex-conversation-copy'
import { readCodexSessionAccountUsage } from './codex-session-account-usage'
import { manageCodexSessionMcp } from './codex-session-mcp'
import * as permission from '../turns/codex-structured-turn-permission'
import { projectCodexSessionOptions } from '../catalog/codex-structured-service-tier'
import type { AgentSessionBackgroundTaskState } from '../../../../shared/agent-session/background-tasks/agent-session-background-task-wire'
import type {
  AgentSessionAcquisition,
  AgentSessionDispatchOutcome,
  StructuredAgentSessionAcquireInput,
  StructuredAgentSessionAdapter as SessionAdapter,
  StructuredAgentSessionSetOptionInput
} from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { CodexJournalTranslationAdmission } from '../journal/codex-structured-journal-contracts'
import { dispatchCodexTurn } from '../turns/codex-structured-turn-start'
import { isCodexTurnOptionKey } from '../turns/codex-turn-option-keys'
import { isNativeLocalLocation as supportsCodexStructuredLocation } from '../../../../shared/execution-host/execution-host'
import { CodexStructuredSessionTeardown } from './codex-structured-session-teardown'
import * as opt from '../catalog/codex-structured-session-options'
import * as messageOptions from '../turns/codex-structured-message-options'
import {
  CodexAcquisitionRegistry,
  requireLiveCodexSession,
  type CodexAcquisitionAttempt,
  type CodexSession,
  type CodexStructuredSessionAdapterDeps,
  type CodexStructuredSessionEvent
} from './codex-structured-session-state'
import * as ev from './codex-structured-provider-events'
import { createCodexStructuredNotificationRetry } from './codex-structured-notification-retry'
import { acquireCodexStructuredSession } from '../acquisition/codex-structured-session-acquire'
import * as requestEndWait from '../turns/codex-request-end-wait'
import { changeCodexThreadGoalWithSettings } from '../threads/codex-structured-thread-goal'
import { startCodexTerminalStopProbe } from '../background-work/codex-background-terminals'
import * as backgroundStops from '../background-work/codex-background-task-stops'
import * as prompts from '../prompts/codex-structured-prompt-ownership'
import { renameCodexProviderSession } from './codex-provider-session-rename'
import { approveCodexAutoReviewDenial } from './codex-auto-review-approval'
import * as codexRewind from '../threads/codex-structured-rewind'
import * as turnEnd from '../turns/codex-structured-turn-end-settlement'
import { codexAcquireFailure } from '../../app-server/codex-startup-outcome'
import { openCodexStart, recoverCodexRewindAtStart } from './codex-structured-start-verdict'
import { CodexComposerPredictions } from '../turns/codex-composer-predictions'
import { codexHoldsLiveProviderProcess } from './codex-live-provider-process'
import { CodexSharedServerLease } from '../../app-server/shared-servers/codex-shared-server-lease'
import { stopCodexDedicatedSubtree } from '../../app-server/shared-servers/codex-thread-subtree-stop'

export class CodexStructuredSessionAdapter implements SessionAdapter {
  private readonly sessions = new Map<string, CodexSession>()
  private readonly acquisitions = new CodexAcquisitionRegistry()
  private readonly notificationRetries: ReturnType<typeof createCodexStructuredNotificationRetry>
  private readonly teardown: CodexStructuredSessionTeardown
  private readonly predictions = new CodexComposerPredictions(this.sessions, () => this.deps)

  constructor(private readonly deps: CodexStructuredSessionAdapterDeps) {
    this.atRestCommands = deps.atRestCommands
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

  supportsLocation = supportsCodexStructuredLocation

  readCommands: NonNullable<SessionAdapter['readCommands']> = (sessionId) =>
    this.sessions.get(sessionId)?.skillReport?.read()

  readonly atRestCommands: CodexStructuredSessionAdapterDeps['atRestCommands']

  renameProviderSession: NonNullable<SessionAdapter['renameProviderSession']> = (input) =>
    renameCodexProviderSession({
      ...input,
      session: this.sessions.get(input.record.sessionId),
      invocation: this.deps.providerInvocation
    })

  permissionModeRequiresAcquisition = permission.codexNativeResumeRequirement(this.sessions)
  runningPermissionMode = permission.codexRunningPermissionMode(this.sessions)

  settlePermissionTransition = permission.createCodexPermissionTransition(this.sessions, this)

  acquire = (input: StructuredAgentSessionAcquireInput): Promise<AgentSessionAcquisition> =>
    acquireCodexStructuredSession({
      input,
      deps: this.deps,
      sessions: this.sessions,
      acquisitions: this.acquisitions,
      notificationRetries: this.notificationRetries,
      deliver: (acquisition, sessionId, event, retainedBytes) =>
        this.deliver(acquisition, sessionId, event, retainedBytes),
      handleServerRequest: (sessionId, request) => this.handleServerRequest(sessionId, request),
      handleUnhandledFrame: (sessionId, kind, payload) =>
        this.handleUnhandledFrame(sessionId, kind, payload),
      forceCloseUnexpected: (sessionId, fence, acquisitionGeneration, reason) =>
        this.teardown.forceCloseUnexpected(sessionId, fence, acquisitionGeneration, reason)
    }).catch((error: unknown) => {
      throw codexAcquireFailure(error)
    })

  open: SessionAdapter['open'] = (input) => openCodexStart(this.acquisitions, input)

  promptSuggestionInterestChanged = this.predictions.interestChanged

  /** Buffers pre-publication events and drops events from superseded children. */
  private deliver(
    acquisition: CodexAcquisitionAttempt['window'],
    sessionId: string,
    event: () => unknown,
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
    session: CodexSession,
    event: CodexStructuredSessionEvent
  ): CodexJournalTranslationAdmission {
    if (event.type === 'notification') {
      turnEnd.noteCodexTurnOpened(session, event.method, event.params)
      if (event.method === 'skills/changed') {
        session.skillReport?.refresh(true)
      }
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
      startCodexTerminalStopProbe(this.sessions, event.sessionId, session, this.deps)
      this.predictions.observe(session, event)
    }
    requestEndWait.settleCodexRequestEndWaiters(session)
    this.deps.onEvent?.(event)
    return admission
  }

  private handleServerRequest(
    sessionId: string,
    request: Parameters<typeof ev.deliverCodexServerRequest>[2]
  ): void {
    ev.deliverCodexServerRequest(sessionId, this.sessions.get(sessionId), request, (s, e) =>
      this.emit(s, e)
    )
  }

  private handleUnhandledFrame(sessionId: string, kind: string, params: unknown): void {
    ev.deliverCodexUnhandledFrame(sessionId, this.sessions.get(sessionId), kind, params, (s, e) =>
      this.emit(s, e)
    )
  }

  /** Test-only compatibility roster; host decisions use durable child records. */
  backgroundTaskState = (sessionId: string): AgentSessionBackgroundTaskState | null | undefined =>
    this.sessions.get(sessionId)?.backgroundTasks.state

  relayOpenWork = backgroundStops.codexRelayOpenWork(this.sessions)
  keptLaunchOutgrown: NonNullable<SessionAdapter['keptLaunchOutgrown']> = (id, outdated, owes) => {
    const s = this.sessions.get(id)
    return s && !s.ended ? s.connection.relay?.launchOutgrown?.(outdated, owes) : undefined
  }
  heldSends = (id: string) => this.sessions.get(id)?.dispatchEchoes.heldSends()

  holdsLiveProviderProcess = codexHoldsLiveProviderProcess(this.sessions, this.acquisitions)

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

  async dispatch(
    input: Parameters<SessionAdapter['dispatch']>[0]
  ): Promise<AgentSessionDispatchOutcome> {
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
  }

  cancelTurn: SessionAdapter['cancelTurn'] = (request) =>
    prompts.cancelCodexStructuredTurn({
      request,
      sessions: this.sessions,
      requestTimeoutMs: this.deps.requestTimeoutMs
    })

  awaitStoppedRequestEnd = requestEndWait.codexStoppedRequestEndWait(this.sessions)

  rewindSupport: NonNullable<SessionAdapter['rewindSupport']> = (sessionId) =>
    this.sessions.get(sessionId)?.historyMode === 'legacy'
      ? { supported: false, reason: 'history-not-paginated' }
      : { supported: true }

  prepareRewind: NonNullable<SessionAdapter['prepareRewind']> = (input) =>
    codexRewind.prepareCodexRewind(this.session(input.sessionId), input, this.deps.requestTimeoutMs)

  rewind: NonNullable<SessionAdapter['rewind']> = (input) =>
    codexRewind.rewindCodexSession(this.session(input.sessionId), input, this.deps.requestTimeoutMs)

  recoverRewind: NonNullable<SessionAdapter['recoverRewind']> = (input) =>
    recoverCodexRewindAtStart(this.sessions, input, this.deps.requestTimeoutMs)

  startupEnding = (id: string, generation: string) => this.acquisitions.endings.get(id, generation)
  retireStartup = (id: string, generation: string) =>
    this.acquisitions.endings.retire(id, generation)

  compact: NonNullable<SessionAdapter['compact']> = (input) =>
    prompts.compactCodexStructuredSession(
      this.session(input.sessionId),
      input,
      this.deps.requestTimeoutMs
    )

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
    input: StructuredAgentSessionSetOptionInput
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

  prepareChatDelete: NonNullable<SessionAdapter['prepareChatDelete']> = async (
    sessionId,
    rootThreadIds
  ) => {
    const session = this.sessions.get(sessionId)
    if (!session || session.ended || session.connection.closed) {
      return
    }
    const roots = [
      ...new Set([session.threadId, ...(rootThreadIds ?? [])].filter((id) => id.length > 0))
    ]
    if (session.connection instanceof CodexSharedServerLease) {
      for (const threadId of roots) {
        if (!session.connection.threads.has(threadId) && !session.connection.heldByOther(threadId)) {
          session.connection.claim(threadId, false, true)
        }
      }
      return
    }
    await stopCodexDedicatedSubtree({
      connection: session.connection,
      rootThreadIds: roots,
      timeoutMs: Math.min(this.deps.requestTimeoutMs, 5_000)
    })
  }

  closeSession: NonNullable<SessionAdapter['closeSession']> = (sessionId, observeClose) =>
    this.teardown.close(sessionId, observeClose)
  forceCloseSession = (sessionId: string): Promise<boolean> => this.teardown.forceClose(sessionId)
  disposeSession: NonNullable<SessionAdapter['disposeSession']> = this.closeSession
  closeAll = (): Promise<void> => this.teardown.closeAll()
  releaseAcquisition = (input: { sessionId: string }): Promise<boolean> =>
    this.teardown.close(input.sessionId)
  hasOwnedAcquisition = (sessionId: string): boolean =>
    this.acquisitions.get(sessionId) !== undefined || this.sessions.has(sessionId)

  private session = (id: string): CodexSession => requireLiveCodexSession(this.sessions, id)
}
