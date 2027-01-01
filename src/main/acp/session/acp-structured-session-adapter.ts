import {
  StructuredAgentSessionInputNotAdmitted,
  withInputOffer
} from '../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import { assertLiveInputTurn } from '../../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import * as sharedPool from '../shared-server/acp-shared-server-pool'
import { startAcpStructuredSession } from './start/acp-structured-start'

import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { AgentSessionExecutionLocation } from '#shared/agent-session/lifecycle/agent-session-record'
import { AgentSessionAcquisitionExitUnprovenError } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-acquisition-errors'

import type * as adapterTypes from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'

import * as dispatchEnd from '../turns/acp-dispatch-rejection'
import { compactAcpSession } from '../turns/acp-compact-dispatch'
import type { AcpStructuredSession } from './acp-structured-session-contract'

import * as msgOptions from '../turns/acp-message-execution-options'
import * as stop from '../turns/acp-structured-stop'
import { acpSteerCommand, refuseLiveModelCommand } from '../turns/acp-pending-steers'
import { acpSteerMode } from '../turns/acp-steer-mode'
import { acpDispatchPrompt } from '../turns/acp-prompt-content'
import * as adapterDeps from './acp-structured-session-adapter-deps'
import { readAcpLiveOptions } from '../options/acp-live-options'
import * as perm from '../options/acp-deferred-permission-mode'
import { trackAcpBackgroundWrite } from '../options/acp-resume-cursor-sync'
import {
  acpControlsSettled,
  adoptSentAcpMode,
  applyAcpSessionOption
} from '../options/acp-session-option-write'
import { reportAcpModelOptionSwitch } from '../timeline/acp-session-event-routing'
import { acpOptionWriteBound, withAcpModelFallback } from '../turns/acp-model-command'
import * as childStop from '../turns/acp-structured-child-stop'
import * as relayWork from './acp-child-relay-open-work'
import * as childState from './children/acp-structured-child'
import { AcpStructuredChildren } from './children/acp-structured-child-lifecycle'
import { AcpConversationCopies } from '../conversation-copy/acp-conversation-copies'
import { AcpTextTasks } from '../text-task/acp-text-task'
import { supportsAcpStructuredLocation } from './acp-structured-location-support'
import { acpAcquireFailure } from './start/acp-startup-outcome'
import { openAcpStart } from './start/acp-structured-start-open'
import { AcpSessionDispatchGates } from './acp-dispatch-gates'
import { AgentSessionOptionRejectedError } from '../../native-chat/agent-session-wire/options/structured-agent-session-option-error'
import { AcpAgentError } from '../transport/acp-errors'

type SessionAdapter = adapterTypes.StructuredAgentSessionAdapter
type SetOptionInput = adapterTypes.StructuredAgentSessionSetOptionInput
type DispatchOutcome = adapterTypes.AgentSessionDispatchOutcome

export class AcpStructuredSessionAdapter implements SessionAdapter {
  readonly atRestCommands: adapterDeps.AcpStructuredSessionAdapterDeps['atRestCommands']
  readonly reconcileAtRestHistory?: SessionAdapter['reconcileAtRestHistory']
  readonly forgetAtRestHistory?: SessionAdapter['forgetAtRestHistory']
  private readonly children: AcpStructuredChildren
  private readonly copies: AcpConversationCopies
  private readonly textTasks: AcpTextTasks
  private readonly sharedServers: ReturnType<typeof sharedPool.resolveAcpSharedServerPool>
  private readonly dispatchGates = new AcpSessionDispatchGates()
  constructor(private readonly deps: adapterDeps.AcpStructuredSessionAdapterDeps) {
    this.atRestCommands = deps.atRestCommands
    const { reconcileAtRestHistory, forgetAtRestHistory } = deps.spec
    Object.assign(this, reconcileAtRestHistory && { reconcileAtRestHistory, forgetAtRestHistory })
    this.children = new AcpStructuredChildren(deps)
    this.copies = new AcpConversationCopies(deps)
    this.textTasks = new AcpTextTasks(deps)
    this.sharedServers = sharedPool.resolveAcpSharedServerPool(deps)
  }

  generateText: NonNullable<SessionAdapter['generateText']> = (input) =>
    this.textTasks.generate(input)

  copyConversation: NonNullable<SessionAdapter['copyConversation']> = (input) =>
    this.copies.copy(input)

  supportsLocation = (location: AgentSessionExecutionLocation): boolean => {
    const { spec, isWindowsProcessStartTimeAvailable } = this.deps
    return supportsAcpStructuredLocation(spec, location, isWindowsProcessStartTimeAvailable)
  }

  async acquire(input: Parameters<SessionAdapter['acquire']>[0]) {
    const sessionId = input.identity.sessionId
    const gate = this.deps.spec.launchGate?.enter(input.signal)
    const attempt = this.children.starts.begin(gate?.signal ?? input.signal)
    try {
      if (!(await this.children.stop(sessionId))) {
        const agent = this.deps.spec.agent
        const error = new Error(`the previous ${agent} child for ${sessionId} could not be stopped`)
        throw new AgentSessionAcquisitionExitUnprovenError(error)
      }
      return await startAcpStructuredSession(
        this.deps,
        this.children,
        { ...input, signal: attempt.signal },
        attempt,
        this.now,
        this.graceMs,
        this.sharedServers
      )
    } catch (error) {
      throw acpAcquireFailure(error)
    } finally {
      this.children.starts.end(attempt)
      gate?.leave()
    }
  }

  open: NonNullable<SessionAdapter['open']> = (input) => openAcpStart(this.children, input)

  startupEnding: NonNullable<SessionAdapter['startupEnding']> = (sessionId, generation) =>
    this.children.endings.get(sessionId, generation)

  retireStartup: NonNullable<SessionAdapter['retireStartup']> = (sessionId, generation) =>
    this.children.endings.retire(sessionId, generation)

  dispatch = withInputOffer(async (input) => {
    const lost = dispatchEnd.lostAcpDispatch(this.children.sessions.get(input.sessionId))
    if (lost) {
      return lost
    }
    const session = this.live(input.sessionId)
    return this.dispatchGates.track(session, input, (mail) => this.dispatchTo(session, input, mail))
  })

  private async dispatchTo(
    session: AcpStructuredSession,
    input: Parameters<SessionAdapter['dispatch']>[0],
    mail: boolean
  ): Promise<DispatchOutcome> {
    const prompt = await acpDispatchPrompt(input.body, session, input.prependedContext)
    if (!Array.isArray(prompt)) {
      return { state: 'rejected', ...prompt }
    }
    const { sessionId, fence, signal, liveTurnId } = input
    const isCurrent = () =>
      this.children.sessions.get(sessionId) === session &&
      session.journalClosed === null &&
      (!session.closeRequested || session.turns.steerCancel.is('recycling'))
    if (!isCurrent()) {
      // Attachment reads may outlive the child; this send never reached it.
      return dispatchEnd.rejectedAcpDispatch(session)
    }
    signal?.throwIfAborted()
    input.onInputPreparation?.()
    return withAcpModelFallback(session, this.writeBound(session, signal), async (fallback) => {
      const recycle = input.admitFreshInput
        ? this.children.staleModels.forSend(input, fallback, this.deps.freshlyListsModel)
        : undefined
      await msgOptions.assertAcpSessionAttached(session, recycle, isCurrent, signal)
      const steersMail = mail && session.turns.steersMail
      const command =
        liveTurnId !== undefined && fallback.command ? refuseLiveModelCommand : fallback.command
      const previousModel = session.options.currentModel()
      const rejectedModel = input.executionOptions?.model
      let prepared: { applied: boolean; confirmedModel?: string }
      try {
        prepared = await msgOptions.prepareAcpMessageOptions(
          session,
          input.executionOptions,
          (key, value) => this.setOption({ sessionId, fence, key, value, signal }),
          () => isCurrent() && !session.closeRequested,
          signal,
          msgOptions.mailModelCommand(command, steersMail, session.turns),
          recycle,
          input.body.origin === 'connector'
        )
      } catch (error) {
        if (
          this.deps.spec.agent === 'gajae-code' &&
          previousModel &&
          rejectedModel &&
          rejectedModel !== previousModel &&
          error instanceof AgentSessionOptionRejectedError &&
          error.optionKey === 'model' &&
          error.cause instanceof AcpAgentError &&
          error.cause.code === -32602
        ) {
          await this.deps
            .restoreRejectedGjcModel?.({
              sessionId,
              fence,
              rejected: rejectedModel,
              previous: previousModel
            })
            .catch((restoreError: unknown) => {
              this.deps.logger?.warn('restoring the running GJC model after rejection failed', {
                scope: 'acp-dispatch-model-restore',
                sessionId,
                error: restoreError
              })
            })
        }
        throw error
      }
      if (!prepared.applied) {
        return dispatchEnd.rejectedAcpDispatch(session)
      }
      if (!session.turns.steerCancel.is('recycling')) {
        await acpControlsSettled(session, signal)
        // A mode picked before this send (or deferred mid-turn) must reach the agent before the prompt does.
        await perm.flushDeferredAcpPermissionMode(session, this.writeBound(session, signal))
      }
      input.signal?.throwIfAborted()
      await input.beforeDispatch?.()
      input.signal?.throwIfAborted()
      const commit = fallback.admitting(() => {
        if (session.ended || session.exitObservedAt !== null) {
          throw new StructuredAgentSessionInputNotAdmitted(dispatchEnd.rejectedAcpDispatch(session))
        }
        msgOptions.assertAcpConfirmedModel(session, prepared.confirmedModel)
        assertLiveInputTurn(liveTurnId, session.lane.openTurnId)
        const fresh = !session.turns.running
        const answering = session.options.answering
        if (
          fresh &&
          answering &&
          (answering.model !== session.options.settledSelection?.model ||
            (prepared.confirmedModel && answering.input !== prepared.confirmedModel))
        ) {
          reportAcpModelOptionSwitch(session, this.deps.onEvent)
        }
        session.turns.dispatch(
          {
            clientMessageId: input.clientMessageId,
            liveTurnId,
            automaticRelease: input.automaticRelease,
            unwatched: input.unwatched,
            prompt,
            requestedAt: input.requestedAt ?? this.now(),
            steerCommand: acpSteerCommand(session, input.body),
            ...msgOptions.acpTurnModelGuard(session, prepared.confirmedModel, input)
          },
          mail ? 'mail' : acpSteerMode(session, input.body)
        )
        if (fresh) {
          adoptSentAcpMode(session.options)
        }
        this.children.staleModels.admitted(sessionId, session.options)
      })
      return dispatchEnd.admitAcpDispatch(session, input.admitFreshInput, isCurrent, commit, signal)
    })
  }

  compact: NonNullable<SessionAdapter['compact']> = async (input) =>
    compactAcpSession(this.live(input.sessionId), input, this.setOption, this.children.sessions)

  cancelTurn: SessionAdapter['cancelTurn'] = async (input) => {
    const existing = this.session(input.sessionId)
    if (input.goalStopRecovery) {
      const { id, holdSends } = input.goalStopRecovery
      if (!childState.isAcpReadySession(existing) || !existing.connection.confirmOwnWorkStopped) {
        return { cancelled: false }
      }
      const { lane } = existing
      const turnId = lane.openTurnId
      const current = () =>
        this.session(input.sessionId) === existing &&
        existing.fence === input.fence &&
        !existing.closeRequested &&
        existing.journalClosed === null &&
        !existing.turns.running &&
        existing.prompts.size === 0 &&
        !lane.translator.agentTurnCalls()?.running &&
        (lane.openTurnId === null || lane.openTurnId === turnId)
      if (
        !(await existing.connection.confirmOwnWorkStopped(id, current, holdSends)) ||
        !current()
      ) {
        return { cancelled: false }
      }
      // GJC already proved idle; settle the captured autonomous turn without sending an interrupt.
      if (turnId !== null && lane.openTurnId === turnId) {
        lane.agentTurn.end('cancelled', 'stop')
      }
      lane.reportGoalStopRecovery()
      return { cancelled: true }
    }
    let liveTurnId: string | null = null
    if (input.turnId === undefined) {
      childStop.stopLostAcpOwnWork(existing, input.prompt)
    } else {
      liveTurnId =
        (await input.resolveLiveTurnId?.()) ??
        (childState.isAcpReadySession(existing)
          ? (existing.lane.openTurnId ?? existing.lane.pendingOpenTurnId ?? null)
          : null)
      if (
        this.session(input.sessionId) !== existing ||
        (liveTurnId !== null && liveTurnId !== input.turnId)
      ) {
        return { cancelled: false, refusal: { turnNotRunning: true } }
      }
      if (liveTurnId === input.turnId) {
        childStop.stopLostAcpOwnWork(existing, input.prompt)
      }
    }
    const session = this.live(input.sessionId)
    if (
      input.turnId !== undefined &&
      (liveTurnId !== input.turnId || !stop.acpStopHasWork(session))
    ) {
      return { cancelled: false, refusal: { turnNotRunning: true } }
    }
    // A chat Stop ends subagents too, even when the root turn ended just before it arrived;
    // a permission card's Cancel stops only its own turn.
    if (!input.prompt) {
      childStop.stopAcpOwnWork(session)
    }
    if (!stop.acpStopHasWork(session)) {
      return { cancelled: false, refusal: { turnNotRunning: true } }
    }
    // The host waits for turn completion or grace expiry, never for the cancel write.
    stop.interruptAcpTurn(session)
    return { cancelled: true }
  }

  private readonly graceMs = (): number => this.deps.stopGraceMs ?? adapterDeps.ACP_STOP_GRACE_MS

  private readonly live = (sessionId: string): AcpStructuredSession => {
    const session = this.children.sessions.get(sessionId)
    if (!session || !childState.isAcpReadySession(session) || session.journalClosed !== null) {
      throw new Error(`no live ${this.deps.spec.agent} child owns ${sessionId}`)
    }
    return session
  }

  awaitStoppedRequestEnd = stop.requestEndWait((id) => this.children.sessions.get(id), this.graceMs)

  settlePermissionTransition = stop.acpPermissionTransition(
    this.live,
    this.graceMs,
    () => this.deps
  )

  launchAccountKey = (id: string) =>
    relayWork.acpChildLaunchAccountKey(this.session(id), this.deps.spec.launchAccount)
  launchAuthRetired = (id: string) => relayWork.acpChildAuthRetired(this.session(id))
  launchAuthSwitched = (id: string) => relayWork.acpChildAuthRetired(this.session(id))
  permissionModeRequiresAcquisition = (id: string, mode: AgentChatPermissionChoice) => {
    const s = this.session(id)
    return childState.isAcpReadySession(s)
      ? perm.acpPermissionModeRequiresAcquisition(s, mode)
      : undefined
  }
  runningPermissionMode = (id: string) => childState.acpRunningPermissionMode(this.session(id))
  permissionModeRefusedByPolicy = (id: string, mode: AgentChatPermissionChoice) =>
    childState.isAcpPermissionModeRefusedByPolicy(this.session(id), mode)
  permissionModePickRefused = this.permissionModeRefusedByPolicy

  applyPermissionMode: NonNullable<SessionAdapter['applyPermissionMode']> = async (input) => {
    const s = this.live(input.sessionId)
    if (s.fence !== input.fence) {
      return
    }
    const hooks = perm.acpDeferredPermissionHooks(s, this.deps)
    await perm.applyAcpPermissionModeWithDeferral(s, input.mode, this.writeBound(s), hooks)
  }

  answerPrompt: SessionAdapter['answerPrompt'] = (input) =>
    this.live(input.sessionId).prompts.answer(input)

  setOption = (input: SetOptionInput) => {
    const s = this.live(input.sessionId)
    const onSwitch = () => reportAcpModelOptionSwitch(s, this.deps.onEvent)
    // Bound option writes so they cannot hold the session queue indefinitely.
    return applyAcpSessionOption(s, input, this.writeBound(s, input.signal), onSwitch).finally(() =>
      trackAcpBackgroundWrite(this.children.pendingBackgroundWrites, s.resumeCursorWrite)
    )
  }

  private writeBound = (session: AcpStructuredSession, signal?: AbortSignal) =>
    acpOptionWriteBound(this.deps, session, signal, (e) => this.children.connectionLost(session, e))

  canSetOptionWhileIdle = (input: SetOptionInput): boolean =>
    childState.canSetAcpOptionWhileIdle(this.children.sessions.get(input.sessionId), input)

  readOptions = async (input: { sessionId: string; fence: number }) =>
    readAcpLiveOptions(this.live(input.sessionId))

  // Not gated on ready: a list reported mid-startup is published only when it arrives.
  readCommands = (id: string) => this.session(id)?.options.readCommands()

  capturePendingOutput: SessionAdapter['capturePendingOutput'] = (input) =>
    this.children.capturePendingOutput?.(input)

  usageLimitWork = (id: string) => {
    const session = this.session(id)
    return session?.spec.agent === 'antigravity' && !session.ended
      ? session.lane?.translator.usageLimitWork(this.now())
      : undefined
  }

  usageLimitResetRead = (id: string, turnItemId: string) =>
    this.children.sessions.get(id)?.resetReads?.get(turnItemId)?.ready

  holdsDispatch = (id: string): boolean => childState.acpHoldsDispatch(this.session(id))

  steeringMode: SessionAdapter['steeringMode'] = (sessionId) => {
    const session = this.children.sessions.get(sessionId)
    // The host keeps later messages until a held steer settles, unless the agent takes them now.
    return childState.isAcpReadySession(session) &&
      (session.turns.takesPromptBetweenRounds ||
        (session.turns.running && session.turns.steersMail && session.turns.takesSteerNow)) &&
      !this.dispatchGates.preparing(session)
      ? 'inject'
      : 'queue'
  }

  takesMailNow = (id: string): boolean => {
    const session = this.children.sessions.get(id)
    return (
      childState.isAcpReadySession(session) &&
      session.turns.takesMailNow &&
      !this.dispatchGates.preparing(session)
    )
  }

  takesSendNow = (id: string) => childState.takesSteer(this.children.sessions.get(id))

  queueBoundaryState = (id: string) =>
    this.dispatchGates.queueBoundaryState(this.children.sessions.get(id))

  private session = (id: string) => this.children.sessions.get(id)
  confirmIdle = (id: string) => relayWork.acpChildConfirmIdle(this.session(id), this.now())
  reconcileStaleChildWork = (id: string) =>
    relayWork.acpChildReconcileStaleWork(this.session(id), this.now())
  relayOpenWork = (id: string) => relayWork.acpChildRelayOpenWork(this.session(id), this.now())
  keptLaunchOutgrown = (id: string, o: boolean, w: () => Promise<boolean>) =>
    relayWork.acpChildKeptLaunchOutgrown(this.session(id), o, w, this.deps.backgroundCompaction)

  endedBeforeAcquire = (sessionId: string, generation: string): boolean =>
    this.children.endedBeforeAcquire.get(sessionId) === generation

  holdsLiveProviderProcess = (sessionId: string, generation: string): boolean => {
    const session = this.children.sessions.get(sessionId)
    return session?.acquisitionGeneration === generation && !session.connection.exited
  }

  acknowledgeSessionRelease = (sessionId: string): void => {
    const s = this.children.sessions.get(sessionId)
    if (s?.ended) {
      trackAcpBackgroundWrite(this.children.pendingBackgroundWrites, s.resumeCursorWrite)
      this.children.sessions.delete(sessionId)
    }
  }

  // Until startup opens the session, the host retains responsibility for held sends.
  heldSends = (sessionId: string): ReadonlySet<string> | undefined =>
    this.children.sessions.get(sessionId)?.turns?.heldSends

  stopBackgroundTasks: NonNullable<SessionAdapter['stopBackgroundTasks']> = (i) =>
    childStop.stopAcpChildren(this.live(i.sessionId), i.fence, i.taskIds, i.acknowledge)

  backgroundTaskStops = (sessionId: string) =>
    childStop.acpChildStopCapabilities(this.children.sessions.get(sessionId))

  helperBackgroundCommand: SessionAdapter['helperBackgroundCommand'] = (sessionId) => {
    const session = this.children.sessions.get(sessionId)
    return session && !session.ended && session.spec.dialect.inTurnBackgroundExecute
      ? session.helperBackgroundCommand?.()
      : undefined
  }

  // A released or closed session's start has no reader left for its ending.
  closeSession: NonNullable<SessionAdapter['closeSession']> = (sessionId, observe, options) => {
    this.children.endings.retire(sessionId)
    const connection =
      this.children.sessions.get(sessionId)?.connection ??
      this.children.starts.failedConnection(sessionId)
    return this.children.close(sessionId).finally(() => {
      const result = options?.forMove && connection?.lastCloseResult
      if (result) {
        observe?.({ root: result.root, workload: result.tree ?? 'unverifiable' })
      }
    })
  }
  disposeSession = this.closeSession
  releaseAcquisition = (input: { sessionId: string }) => this.closeSession(input.sessionId)
  hasOwnedAcquisition = (sessionId: string): boolean =>
    this.children.sessions.has(sessionId) ||
    this.children.starts.failedSessionIds().includes(sessionId) ||
    this.children.retiringCompactions.has(sessionId)
  forceCloseSession = (sessionId: string): Promise<boolean> => this.children.close(sessionId, false)

  closeAll = (): Promise<void> =>
    sharedPool.closeAdapterWithSharedServers(
      this.children,
      [this.atRestCommands?.closeAll?.(), this.copies.closeAll(), this.textTasks.closeAll()],
      this.sharedServers
    )

  drainPendingWrites = () => this.children.drainPendingWrites()

  private readonly now = (): number => (this.deps.now ?? Date.now)()
}
