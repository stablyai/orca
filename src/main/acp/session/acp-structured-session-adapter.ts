import { startAcpStructuredSession } from './start/acp-structured-start'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'

import type { AgentSessionExecutionLocation } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { AgentSessionAcquisitionExitUnprovenError } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-acquisition-errors'

import type {
  AgentSessionAcquisition,
  AgentSessionDispatchOutcome as DispatchOutcome,
  StructuredAgentSessionAcquireInput,
  StructuredAgentSessionAdapter as SessionAdapter,
  StructuredAgentSessionSetOptionInput as SetOptionInput
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'

import { admitAcpDispatch, rejectedAcpDispatch } from '../turns/acp-dispatch-rejection'
import type { AcpStructuredSession } from './acp-structured-session-contract'

import { applyAcpMessageOptions, mailModelCommand } from '../turns/acp-message-execution-options'
import * as stop from '../turns/acp-structured-stop'
import { acpDispatchPrompt } from '../turns/acp-prompt-content'
import {
  ACP_STOP_GRACE_MS,
  type AcpStructuredSessionAdapterDeps
} from './acp-structured-session-adapter-deps'
import { readAcpLiveOptions } from '../options/acp-live-options'
import { acpRunningPermission } from '../options/acp-live-permission-mode'
import * as perm from '../options/acp-deferred-permission-mode'
import { acpControlsSettled, applyAcpSessionOption } from '../options/acp-session-option-write'
import { acpOptionWriteBound, withAcpModelFallback } from '../turns/acp-model-command'
import {
  acpChildStopCapabilities,
  closeAcpChildSessions,
  stopAcpChildren
} from '../turns/acp-structured-child-stop'
import {
  acpChildKeptLaunchOutgrown,
  acpChildRelayOpenWork,
  acpChildConfirmIdle
} from './acp-child-relay-open-work'
import * as childState from './children/acp-structured-child'
import { AcpStructuredChildren } from './children/acp-structured-child-lifecycle'
import { AcpConversationCopies } from '../conversation-copy/acp-conversation-copies'
import { AcpTextTasks } from '../text-task/acp-text-task'
import { supportsAcpStructuredLocation } from './acp-structured-location-support'
import { acpAcquireFailure } from './start/acp-startup-outcome'
import { openAcpStart } from './start/acp-structured-start-open'
import { orchestrationMailNotice } from '../../../shared/agent-session/journal/agent-session-message-source'

export class AcpStructuredSessionAdapter implements SessionAdapter {
  readonly atRestCommands: AcpStructuredSessionAdapterDeps['atRestCommands']
  private readonly children: AcpStructuredChildren
  private readonly copies: AcpConversationCopies
  private readonly textTasks: AcpTextTasks
  /** Mail still preparing holds the steering slot, so the host keeps the next one unprepared. */
  private readonly preparingMail = new WeakMap<AcpStructuredSession, number>()
  constructor(private readonly deps: AcpStructuredSessionAdapterDeps) {
    this.atRestCommands = deps.atRestCommands
    this.children = new AcpStructuredChildren(deps)
    this.copies = new AcpConversationCopies(deps)
    this.textTasks = new AcpTextTasks(deps)
  }

  generateText: NonNullable<SessionAdapter['generateText']> = (input) =>
    this.textTasks.generate(input)

  copyConversation: NonNullable<SessionAdapter['copyConversation']> = (input) =>
    this.copies.copy(input)

  supportsLocation = (location: AgentSessionExecutionLocation): boolean => {
    const { spec, isWindowsProcessStartTimeAvailable } = this.deps
    return supportsAcpStructuredLocation(spec, location, isWindowsProcessStartTimeAvailable)
  }

  async acquire(input: StructuredAgentSessionAcquireInput): Promise<AgentSessionAcquisition> {
    const sessionId = input.identity.sessionId
    const gate = this.deps.spec.launchGate?.enter(input.signal)
    const attempt = this.children.starts.begin(gate?.signal ?? input.signal)
    try {
      if (!(await this.children.stop(sessionId))) {
        throw new AgentSessionAcquisitionExitUnprovenError(
          new Error(
            `the previous ${this.deps.spec.agent} child for ${sessionId} could not be stopped`
          )
        )
      }
      return await startAcpStructuredSession(
        this.deps,
        this.children,
        { ...input, signal: attempt.signal },
        attempt,
        this.now,
        this.graceMs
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

  async dispatch(input: Parameters<SessionAdapter['dispatch']>[0]): Promise<DispatchOutcome> {
    const lost = this.children.sessions.get(input.sessionId)
    if (lost && lost.journalClosed !== null) {
      // Protocol loss prevents dispatch even before exit is proven.
      return rejectedAcpDispatch(lost)
    }
    const session = this.live(input.sessionId)
    if (orchestrationMailNotice(input.body.from) === null) {
      return this.dispatchTo(session, input, false)
    }
    this.preparingMail.set(session, (this.preparingMail.get(session) ?? 0) + 1)
    try {
      return await this.dispatchTo(session, input, true)
    } finally {
      this.preparingMail.set(session, (this.preparingMail.get(session) ?? 1) - 1)
    }
  }

  private async dispatchTo(
    session: AcpStructuredSession,
    input: Parameters<SessionAdapter['dispatch']>[0],
    mail: boolean
  ): Promise<DispatchOutcome> {
    const prompt = await acpDispatchPrompt(input.body, session)
    if (!Array.isArray(prompt)) {
      return { state: 'rejected', ...prompt }
    }
    const { sessionId, fence, signal } = input
    const isCurrent = () =>
      this.children.sessions.get(sessionId) === session &&
      session.journalClosed === null &&
      (!session.closeRequested || session.turns.steerCancel.is('recycling'))
    if (!isCurrent()) {
      // Attachment reads may outlive the child; this send never reached it.
      return rejectedAcpDispatch(session)
    }
    signal?.throwIfAborted()
    input.onInputPreparation?.()
    return withAcpModelFallback(session, this.writeBound(session, signal), async (fallback) => {
      const optionsApplied = await applyAcpMessageOptions(
        session,
        input.executionOptions,
        (key, value) => this.setOption({ sessionId, fence, key, value, signal }),
        () => isCurrent() && !session.closeRequested,
        signal,
        mailModelCommand(fallback.command, mail && session.turns.steersMail, session.turns),
        input.admitFreshInput
          ? () => this.children.claimStaleModelRecycle(sessionId, input.clientMessageId)
          : undefined
      )
      if (!optionsApplied) {
        return rejectedAcpDispatch(session)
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
        const modelId =
          session.agyHostQuotaCredential && !session.turns.running
            ? session.options.concreteModelId()
            : undefined
        if (session.agyHostQuotaCredential) {
          delete session.agyQuotaTurn
        }
        session.turns.dispatch(
          {
            clientMessageId: input.clientMessageId,
            prompt,
            requestedAt: input.requestedAt ?? this.now()
          },
          mail ? 'mail' : input.body.from === undefined ? 'steer' : 'cancel'
        )
        if (modelId) {
          const turn = session.lane.promptTurnIdentity(input.clientMessageId)
          if (turn) {
            session.agyQuotaTurn = { turnItemId: agentJournalItemKey(turn), modelId }
          }
        }
      })
      return admitAcpDispatch(session, input.admitFreshInput, isCurrent, commit, signal)
    })
  }

  compact: NonNullable<SessionAdapter['compact']> = async (input) => {
    const session = this.live(input.sessionId)
    await acpControlsSettled(session)
    return session.turns.compact(input.command)
  }

  cancelTurn: SessionAdapter['cancelTurn'] = async (input) => {
    const session = this.live(input.sessionId)
    // Refuse a stale named turn; a handover with no journal turn can stop the in-flight prompt.
    const liveTurnId = (await input.resolveLiveTurnId?.()) ?? session.lane.openTurnId
    if (input.turnId !== undefined && liveTurnId !== null && input.turnId !== liveTurnId) {
      return { cancelled: false, refusal: { turnNotRunning: true } }
    }
    // A chat Stop ends subagents too, even when the root turn ended just before it arrived;
    // a permission card's Cancel stops only its own turn.
    if (!input.prompt) {
      closeAcpChildSessions(session)
    }
    if (!stop.acpStopHasWork(session)) {
      return { cancelled: false, refusal: { turnNotRunning: true } }
    }
    // The host waits for turn completion or grace expiry, never for the cancel write.
    stop.interruptAcpTurn(session)
    return { cancelled: true }
  }

  private readonly graceMs = (): number => this.deps.stopGraceMs ?? ACP_STOP_GRACE_MS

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

  launchAccountKey = (): string | null => this.deps.spec.launchAccount?.target() ?? null

  permissionModeRequiresAcquisition: NonNullable<
    SessionAdapter['permissionModeRequiresAcquisition']
  > = (id, mode) => {
    const s = this.children.sessions.get(id)
    return childState.isAcpReadySession(s)
      ? perm.acpPermissionModeRequiresAcquisition(s, mode)
      : undefined
  }

  runningPermissionMode: NonNullable<SessionAdapter['runningPermissionMode']> = (id) => {
    const s = this.children.sessions.get(id)
    return childState.isAcpReadySession(s) ? (acpRunningPermission(s) ?? undefined) : undefined
  }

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
    const session = this.live(input.sessionId)
    // Bound option writes so they cannot hold the session queue indefinitely.
    return applyAcpSessionOption(session, input, this.writeBound(session, input.signal))
  }

  private writeBound = (session: AcpStructuredSession, signal?: AbortSignal) =>
    acpOptionWriteBound(this.deps, session, signal, (e) => this.children.connectionLost(session, e))

  canSetOptionWhileIdle = (input: SetOptionInput): boolean =>
    childState.canSetAcpOptionWhileIdle(this.children.sessions.get(input.sessionId), input)

  readOptions = async (input: { sessionId: string; fence: number }) => {
    const session = this.live(input.sessionId)
    return readAcpLiveOptions(session, session.permissionModes)
  }

  // Not gated on ready: a list reported mid-startup is published only when it arrives.
  readCommands = (sessionId: string) =>
    this.children.sessions.get(sessionId)?.options.readCommands()

  capturePendingOutput: SessionAdapter['capturePendingOutput'] = (input) =>
    this.children.capturePendingOutput?.(input)

  holdsDispatch = (sessionId: string): boolean => {
    const session = this.children.sessions.get(sessionId)
    return session ? childState.isAcpReadySession(session) && session.turns.running : false
  }

  agyQuotaLaunch: NonNullable<SessionAdapter['agyQuotaLaunch']> = (id, fence, turnItemId) => {
    const session = this.children.sessions.get(id)
    const turn = session?.agyQuotaTurn
    return childState.isAcpReadySession(session) &&
      session.fence === fence &&
      !session.closeRequested &&
      !session.connection.closed &&
      !session.turns.running &&
      !session.turns.holdsSteers &&
      session.lane.openTurnId === null &&
      turn?.turnItemId === turnItemId &&
      turn.modelId === session.options.concreteModelId()
      ? { fence, modelId: turn.modelId, hostCredential: true }
      : undefined
  }

  steeringMode: SessionAdapter['steeringMode'] = (sessionId) => {
    const session = this.children.sessions.get(sessionId)
    // One mail at a time: the host keeps later mail until a held steer settles.
    return childState.isAcpReadySession(session) &&
      session.turns.running &&
      session.turns.steersMail &&
      !session.turns.holdsSteers &&
      !this.preparingMail.get(session)
      ? 'inject'
      : 'queue'
  }

  confirmIdle: NonNullable<SessionAdapter['confirmIdle']> = (sessionId) =>
    acpChildConfirmIdle(this.children.sessions.get(sessionId))

  relayOpenWork = (id: string) => acpChildRelayOpenWork(this.children.sessions.get(id))
  keptLaunchOutgrown = (id: string, toolsOutdated: boolean, owesWork: () => Promise<boolean>) =>
    acpChildKeptLaunchOutgrown(this.children.sessions.get(id), toolsOutdated, owesWork)

  endedBeforeAcquire = (sessionId: string, generation: string): boolean =>
    this.children.endedBeforeAcquire.get(sessionId) === generation

  holdsLiveProviderProcess = (sessionId: string, generation: string): boolean => {
    const session = this.children.sessions.get(sessionId)
    return session?.acquisitionGeneration === generation && !session.connection.exited
  }

  acknowledgeSessionRelease = (sessionId: string): void => {
    const session = this.children.sessions.get(sessionId)
    if (session?.ended) {
      this.children.sessions.delete(sessionId)
    }
  }

  // Until startup opens the session, the host retains responsibility for held sends.
  heldSends = (sessionId: string): ReadonlySet<string> | undefined =>
    this.children.sessions.get(sessionId)?.turns?.heldSends

  stopBackgroundTasks: NonNullable<SessionAdapter['stopBackgroundTasks']> = (input) =>
    stopAcpChildren(this.live(input.sessionId), input.fence, input.taskIds, input.acknowledge)

  backgroundTaskStops = (sessionId: string) =>
    acpChildStopCapabilities(this.children.sessions.get(sessionId))

  // A released or closed session's start has no reader left for its ending.
  closeSession = (sessionId: string): Promise<boolean> => {
    this.children.endings.retire(sessionId)
    return this.children.close(sessionId)
  }
  disposeSession = this.closeSession
  releaseAcquisition = (input: { sessionId: string }) => this.closeSession(input.sessionId)
  hasOwnedAcquisition = (sessionId: string): boolean =>
    this.children.sessions.has(sessionId) ||
    this.children.starts.failedSessionIds().includes(sessionId)
  forceCloseSession = (sessionId: string): Promise<boolean> => this.children.close(sessionId, false)

  async closeAll(): Promise<void> {
    this.children.endings.clear()
    await this.children.closeAll([
      this.atRestCommands?.closeAll?.(),
      this.copies.closeAll(),
      this.textTasks.closeAll()
    ])
  }

  private readonly now = (): number => (this.deps.now ?? Date.now)()
}
