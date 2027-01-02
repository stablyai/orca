// Steers wait for cancellation, inject via extension, or overlap on dialects that yield in place.

import type { AcpSteerState } from '../../native-chat/agent-session-journal/journal-automatic-submission'
import type {
  AgentSessionCommandAdmission,
  StructuredAgentSessionCommandRun
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { AcpPromptCancel } from '../acp-dialects/acp-dialect'
import { startsWithAcpCommand } from '../options/acp-session-slash-command'
import { acpPromptTurnId, type AcpPromptOpening } from '../timeline/acp-prompt-turns'
import {
  acpPromptRequestedRenameTitle,
  type AcpRequestedRename
} from '../timeline/acp-session-title'
import { ACP_PROMPT_REQUIRED_GRACE_MS, AcpPendingSteers } from './acp-pending-steers'
import { AcpSteerCancel } from './acp-steer-cancel'
import { stoppedSteerMarker } from './acp-steer-group'
import { AcpInputWait } from './acp-input-wait'
import { AcpTurnFlight } from './acp-structured-turn-flight'
import {
  interruptAcpUnpromptedTurn,
  runAcpCompactTurn,
  settleAcpEndedTurns,
  type AcpEarlierPromptAnswer
} from './acp-structured-turn-settlement'
import type {
  AcpSteerMode,
  AcpStructuredTurnsDeps,
  AcpTurnSend as Send
} from './acp-turn-dispatch-contract'
import { AcpTurnIdleWaiters } from './acp-turn-idle-waiters'
import { AcpSideChannelCompaction } from './acp-side-channel-compaction'

export class AcpStructuredTurns {
  readonly steerCancel: AcpSteerCancel<Send>
  private readonly steers: AcpPendingSteers
  private readonly flight: AcpTurnFlight
  private readonly inputWait: AcpInputWait
  /** Mail and a person's Steer join a running prompt via steering extension or concurrent prompt instead of cancelling. */
  get steersMail(): boolean {
    return this.deps.steering !== undefined || this.deps.dialect?.promptSteers === true
  }
  private readonly idleWaiters = new AcpTurnIdleWaiters()
  private ended = false
  private stopAt: number | null = null
  private stopCancel: Exclude<AcpPromptCancel, 'steer'> | null = null
  private hostSteerCancel = false
  private hostCancelMessageId: string | undefined
  private preparingSteers = 0
  private withdrawals = 0
  /** A prompt ended while a steer was held; reported once nothing waits. */
  private promptsDone = false
  private readonly compaction = new AcpSideChannelCompaction()

  constructor(private readonly deps: AcpStructuredTurnsDeps) {
    this.steerCancel = new AcpSteerCancel(
      deps,
      () => this.holdsSteers() || this.hostSteerCancel,
      () => this.compaction.abort()
    )
    this.steers = new AcpPendingSteers(deps, {
      // A preparing steer's model command or recycle close owns the prompt slot.
      busy: () => this.running || this.preparingSteers > 0 || this.steerCancel.is('recycling'),
      joinableTurn: () =>
        this.flight.active && this.acceptsRequests
          ? deps.lane.promptTurnIdentity(this.flight.active.send.clientMessageId)
          : null,
      start: (send) => this.flight.start(send),
      cancel: () => this.flight.cancelForSteer(),
      canPromptSteer: () => this.flight.canPromptSteer(),
      launchPromptSteer: (send) => this.flight.launchSteer(send),
      liveWorkWaitMs: () =>
        this.flight.active
          ? deps.lane.translator.ownership.liveWorkWaitMs(
              acpPromptTurnId(this.flight.active.send.clientMessageId),
              ACP_PROMPT_REQUIRED_GRACE_MS
            )
          : 0,
      waitsForInput: () => this.inputWait.waiting,
      onSettled: () => {
        this.flight.queueBoundary.sync()
        this.notifyIdle()
      }
    })
    this.flight = new AcpTurnFlight({
      deps,
      sink: this.steers,
      steerCancel: this.steerCancel,
      isEnded: () => this.ended,
      stopCancel: () => this.stopCancel,
      isPreparingSteers: () => this.preparingSteers > 0,
      holdsSteers: () => this.holdsSteers() || this.hostSteerCancel,
      markEnded: () => {
        this.ended = true
      },
      clearStop: () => {
        this.stopAt = null
        this.stopCancel = null
        this.hostSteerCancel = false
      },
      advanceSteers: () => this.steers.advance(),
      notifyIdle: (promptsDone) => this.notifyIdle(promptsDone)
    })
    this.inputWait = new AcpInputWait(
      deps,
      () => this.activePrompt,
      () => {
        this.steers.advance()
        deps.onQueueBoundary?.()
      }
    )
    if (deps.dialect?.inputWait) {
      deps.lane.translator.beforeUpdate = (update) => this.inputWait.observe(update)
    }
    if (deps.dialect?.promptSteers) {
      deps.lane.translator.beforeUpdate = (update) => this.flight.observe(update, false)
      deps.lane.translator.beforeRequest = (request) => this.flight.observe(request)
    }
    if (deps.steering ?? deps.dialect?.sessionSteering ?? deps.dialect?.steerCommand) {
      deps.lane.onTurnOpened(() => this.steers.turnOpened())
    }
  }

  /** An agent that must be asked answers after its turns began here; undefined when it cannot steer. */
  settleSteering(steering: AcpStructuredTurnsDeps['steering']): void {
    this.steers.settleSteering(steering)
  }

  capturePendingSend(clientMessageId: string): () => boolean {
    const { active, steering } = this.flight
    const entry =
      active?.send.clientMessageId === clientMessageId
        ? active
        : steering.find((steer) => steer.send.clientMessageId === clientMessageId)
    return () =>
      entry !== undefined &&
      (this.flight.active === entry || this.flight.waiting.has(entry)) &&
      !this.ended
  }

  get running(): boolean {
    return this.flight.running
  }

  /** Newest first, with the steers released into the active turn until that turn ends. Runs per
   *  update, so it walks the lists in place. */
  requestedRename(availableCommands?: readonly { name: string }[]): AcpRequestedRename | null {
    const { steering, joined, active } = this.flight
    for (let index = steering.length + joined.length - 1; index >= -1; index -= 1) {
      const flight =
        index >= joined.length
          ? steering[index - joined.length]
          : index >= 0
            ? joined[index]
            : active
      if (!flight) {
        continue
      }
      const title = acpPromptRequestedRenameTitle(flight.send.prompt, availableCommands)
      if (title !== null) {
        return { requestId: flight.send.clientMessageId, title }
      }
    }
    return null
  }

  get startsPromptNow(): boolean {
    return !this.running && !this.steers.held && !this.steerCancel.is('recycling')
  }

  get activePrompt(): Send | undefined {
    return this.flight.active?.send
  }

  /** The running prompt is this command as the person sent it, whatever follows its name. */
  typedCommandSource(command: string): 'live' | 'restored' | undefined {
    const prompt = this.activePrompt
    const block = prompt?.prompt.find(({ type }) => type === 'text')
    if (block?.type !== 'text' || !startsWithAcpCommand(block.text, command)) {
      return undefined
    }
    return prompt?.adopted ? 'restored' : 'live'
  }

  /** Interactive requests wait for the person unless Stop or a cancel-steer cuts them short. */
  get acceptsRequests(): boolean {
    return (
      this.stopAt === null &&
      !this.steerCancel.is('recycling') &&
      (this.flight.active === null || !this.steerCancel.isCancelled(this.flight.active.send)) &&
      !this.ended
    )
  }

  get heldSends(): ReadonlySet<string> {
    return this.steers.unsettled
  }
  /** One steer at a time, except where the agent reads every waiting steer together. */
  get takesSteerNow(): boolean {
    return !this.holdsSteers() || this.takesPromptSteer
  }
  /** A send now goes straight to an agent that reads every waiting message together. */
  get takesPromptSteer(): boolean {
    return !this.steers.held && this.flight.canPromptSteer()
  }
  /** The agent's own rounds are running, and it runs a new prompt before the next one. */
  get takesPromptBetweenRounds(): boolean {
    return (
      this.deps.dialect?.takesPromptsBetweenRounds === true &&
      this.startsPromptNow &&
      !this.stopped &&
      this.deps.lane.translator.agentTurnCalls() !== null
    )
  }
  /** The prompt only waits for input, so mail may end it; other messages keep their place. */
  get takesMailNow(): boolean {
    return this.inputWait.waiting && this.acceptsRequests && !this.holdsSteers()
  }
  /** Queue-boundary state for queued follow-ups while `session/prompt` waits on background work or
   *  the agent runs rounds of its own. */
  get queueBoundaryState(): 'drain' | 'hold' | undefined {
    return this.takesPromptBetweenRounds ? 'drain' : this.flight.queueBoundary.state
  }
  syncQueueBoundary(): void {
    this.flight.queueBoundary.sync()
    this.inputWait.sync()
  }
  /** Whether steers beyond the caller's own `ownHolds` preparing holds are held. */
  holdsSteers(ownHolds = 0): boolean {
    return this.flight.steering.length > 0 || this.steers.held || this.preparingSteers > ownHolds
  }
  get withdrawalEpoch(): number {
    return this.withdrawals
  }
  get stopped(): boolean {
    return this.stopAt !== null
  }
  /** First Stop time on the Date.now clock. */
  get stoppedAt(): number | null {
    return this.stopAt
  }

  steerState(
    preparing: boolean,
    hasCommand: boolean,
    waitCommands?: readonly string[]
  ): AcpSteerState {
    if (this.startsPromptNow) {
      return { mode: 'write', interruptCancels: false, preferMessageId: this.hostCancelMessageId }
    }
    const { dialect, steering, steeringUnconfirmed: unconfirmed } = this.deps
    if (dialect?.promptSteers) {
      return {
        mode: !preparing && this.takesPromptSteer ? 'write' : 'wait',
        interruptCancels: false
      }
    }
    const active = this.flight.active
    const open =
      active &&
      this.acceptsRequests &&
      this.deps.lane.promptTurnIdentity(active.send.clientMessageId)
    const write = !this.ended && !unconfirmed && !preparing && !this.holdsSteers() && Boolean(open)
    return {
      mode: !steering && !unconfirmed && !hasCommand ? 'cancel' : write ? 'write' : 'wait',
      interruptCancels: true,
      steerCommandOnly: hasCommand && !steering && !unconfirmed,
      waitCommands
    }
  }

  requestHostSteerCancel(options?: { messageId?: string; automaticMail?: true }): void {
    const busy = options?.automaticMail && this.deps.dialect?.inputWait && !this.inputWait.waiting
    if (this.ended || !this.running || this.steerCancel.is('recycling') || busy) {
      return
    }
    this.hostSteerCancel = true
    if (options?.automaticMail && options.messageId) {
      this.hostCancelMessageId ??= options.messageId
    }
    this.flight.cancelForSteer()
  }

  /** A Stop covers the running prompt or the agent's own open turn; later work may ask again. */
  stop(at: number, reason: Exclude<AcpPromptCancel, 'steer'> = 'stop'): boolean {
    this.hostSteerCancel = false
    this.hostCancelMessageId = undefined
    this.flight.queueBoundary.clear()
    this.compaction.abort()
    const agentTurn = this.running ? null : this.deps.lane.openTurnId
    if (this.running || agentTurn !== null) {
      if (this.stopAt === null) {
        this.stopAt = at
        this.stopCancel = reason
        this.flight.waiting.stopped()
        if (agentTurn !== null) {
          void this.deps.lane.whenTurnLeaves(agentTurn).then(() => {
            if (this.stopAt === at) {
              this.stopAt = null
              this.stopCancel = null
            }
          })
        }
      } else if (reason === 'stop') {
        this.stopCancel = 'stop'
      }
    }
    this.withdrawals += 1
    this.steerCancel.clear()
    const withdrawn = this.steers.stop()
    this.notifyIdle()
    return withdrawn
  }

  /** Earlier admitted steers retain their native queue and settlement while the host holds new input. */
  interruptForPermissionTransition(): void {
    if (!this.flight.active) {
      interruptAcpUnpromptedTurn(this.deps)
      return
    }
    this.flight.interruptActive('stop')
  }

  whenIdle(signal?: AbortSignal, scope: 'all' | 'prompt' = 'all'): Promise<void> {
    const promptOnly = scope === 'prompt'
    const idle = () =>
      this.ended ||
      (!this.running && !this.steerCancel.is('recycling') && (promptOnly || !this.holdsSteers()))
    return signal?.aborted || idle() ? Promise.resolve() : this.idleWaiters.wait(idle, signal)
  }

  /** A steer whose controls must run as a prompt first holds its place until released. */
  holdSteer(): () => void {
    this.preparingSteers += 1
    this.flight.interruptActive('steer')
    return () => {
      this.preparingSteers -= 1
      if (!this.ended && !this.steerCancel.is('recycling')) {
        this.steers.advance()
        this.flight.queueBoundary.sync()
        if (this.running && !this.holdsSteers()) {
          this.deps.onQueueBoundary?.()
        }
      }
      this.notifyIdle()
    }
  }

  /** A Stop or teardown since `epoch` withdraws a preparing steer like any held steer. */
  withdrawnSince(epoch: number): 'stopped' | 'ended' | null {
    return this.ended ? 'ended' : this.withdrawals === epoch ? null : 'stopped'
  }

  dispatch(send: Send, mode: AcpSteerMode): void {
    if (this.ended) {
      return
    }
    this.steers.unsettled.add(send.clientMessageId)
    if (this.startsPromptNow) {
      this.hostCancelMessageId = undefined
      this.flight.start(send)
      return
    }
    this.steers.submit(send, mode)
  }

  /** The host owns compaction-message settlement; reuse its open command turn. */
  async compact(
    command: StructuredAgentSessionCommandRun,
    beforeSend?: () => void
  ): Promise<AgentSessionCommandAdmission> {
    await runAcpCompactTurn(
      this.deps,
      command,
      () =>
        this.running ||
        this.steers.held ||
        this.ended ||
        this.steerCancel.is('recycling') ||
        this.compaction.needsClose() ||
        (this.deps.compactSession !== undefined && this.deps.lane.openTurnId !== null),
      (send, promptId) =>
        this.flight.startCompact(send, promptId, this.compaction.start(this.deps.compactSession)),
      beforeSend
    )
    return { state: 'accepted', providerIdentity: null }
  }

  /** Returns the side-channel compaction handle when a helper is running, closing, or unproven. */
  pendingCompaction(): AcpSideChannelCompaction | null {
    return this.compaction.needsClose() ? this.compaction : null
  }

  accept(clientMessageId: string): void {
    this.steers.accept(clientMessageId)
  }

  /** Teardown rejects held steers; unconfirmed in-flight sends remain unknown. */
  end(reason: string, cause?: Error): void {
    this.ended = true
    this.inputWait.clear()
    const steerStop = stoppedSteerMarker(this.stopCancel, this.flight)
    this.flight.queueBoundary.clear()
    this.compaction.abort()
    this.flight.cancelPromoted = null
    this.steers.end(reason, this.steerCancel.end())
    const inFlight = { active: this.flight.active, steering: this.flight.waiting.take(), steerStop }
    this.flight.active = null
    this.flight.joined = []
    this.stopAt = null
    this.stopCancel = null
    this.hostSteerCancel = false
    this.hostCancelMessageId = undefined
    settleAcpEndedTurns(this.deps, this.steers, inFlight, reason, cause)
    this.notifyIdle()
  }

  /** An earlier app's prompt to a kept agent: its answer ends the open turn; its send settles here. */
  adoptEarlier(
    send: Pick<Send, 'clientMessageId' | 'prompt'>,
    answered: AcpEarlierPromptAnswer,
    ...opening: AcpPromptOpening
  ) {
    if (
      (!this.running || this.flight.canAdoptSteer()) &&
      !this.ended &&
      !this.steerCancel.is('recycling')
    ) {
      this.steers.unsettled.add(send.clientMessageId)
      this.flight.adoptEarlier(send, answered, ...opening)
    }
  }

  private notifyIdle = (promptsDone = false): void => {
    this.idleWaiters.wake()
    this.promptsDone ||= promptsDone
    if (!this.ended && !this.holdsSteers() && (!this.running || this.takesPromptSteer)) {
      if (!this.running && this.promptsDone) {
        this.promptsDone = false
        this.deps.onPromptsDone?.()
      }
      this.deps.onQueueBoundary?.()
    }
  }
}
