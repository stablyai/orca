import type {
  AcpSteerMode,
  AcpStructuredTurnsDeps,
  AcpTurnSend as Send
} from './acp-turn-dispatch-contract'
import { AcpPendingSteers } from './acp-pending-steers'
import { AcpSteerCancel } from './acp-steer-cancel'
import type {
  AgentSessionCommandAdmission,
  StructuredAgentSessionCommandRun
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { acpCompactPrompt } from './acp-compaction-turn'
import {
  AcpAgentError,
  AcpAuthRequiredError,
  AcpConnectionClosedError
} from '../transport/acp-errors'
import { acpPromptRejection } from './acp-prompt-failure'
import { AcpTurnIdleWaiters } from './acp-turn-idle-waiters'
import type { PromptResponse } from '../generated/acp-protocol.generated'
import type { AcpPromptOpening } from '../timeline/acp-prompt-turns'

export class AcpStructuredTurns {
  private active: Send | null = null
  readonly steerCancel: AcpSteerCancel<Send>
  private readonly steers: AcpPendingSteers
  /** Mail joins a running prompt through the steering extension instead of cancelling it. */
  readonly steersMail: boolean
  private readonly idleWaiters = new AcpTurnIdleWaiters()
  private ended = false
  private stopAt: number | null = null
  // Steers still preparing their controls; they hold their place like queued steers.
  private preparingSteers = 0
  // Counts Stops: finish() clears stopAt before a preparing steer can see it.
  private withdrawals = 0

  constructor(private readonly deps: AcpStructuredTurnsDeps) {
    const joinableTurn = () =>
      this.active && this.acceptsRequests
        ? deps.lane.promptTurnIdentity(this.active.clientMessageId)
        : null
    this.steersMail = deps.steeringSessionId !== undefined
    this.steerCancel = new AcpSteerCancel(deps)
    this.steers = new AcpPendingSteers(deps, {
      // A preparing steer's model command or recycle close owns the prompt slot.
      busy: () => this.running || this.preparingSteers > 0 || this.steerCancel.is('recycling'),
      joinableTurn,
      start: (send) => this.start(send),
      cancel: () => this.cancelForSteer(),
      onSettled: () => this.notifyIdle()
    })
    if (this.steersMail) {
      deps.lane.onTurnOpened(() => {
        if (this.steers.held && joinableTurn()) {
          this.steers.advance()
        }
      })
    }
  }

  capturePendingSend(clientMessageId: string): () => boolean {
    const send = this.active?.clientMessageId === clientMessageId ? this.active : null
    return () => send !== null && this.active === send && !this.ended
  }

  get running(): boolean {
    return this.active !== null
  }

  /** Interactive requests wait for the person, including in turns the agent began itself, unless Stop or a steer cuts them short. */
  get acceptsRequests(): boolean {
    return (
      this.stopAt === null &&
      !this.steerCancel.is('recycling') &&
      (this.active === null || !this.steerCancel.isCancelled(this.active)) &&
      !this.ended
    )
  }

  get heldSends(): ReadonlySet<string> {
    return this.steers.unsettled
  }
  get holdsSteers(): boolean {
    return this.steers.held || this.preparingSteers > 0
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

  /** A Stop covers the running prompt or the agent's own open turn; later work may ask again. */
  stop(at: number): boolean {
    const agentTurn = this.active ? null : this.deps.lane.openTurnId
    if ((this.active || agentTurn !== null) && this.stopAt === null) {
      this.stopAt = at
      if (agentTurn !== null) {
        void this.deps.lane.whenTurnLeaves(agentTurn).then(() => {
          if (this.stopAt === at) {
            this.stopAt = null
          }
        })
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
    if (this.active) {
      this.cancelForSteer(false)
    } else if (this.deps.lane.openTurnId !== null && !this.deps.lane.agentTurn.endUnasked()) {
      this.deps.withdrawRequests()
      void this.deps.connection.cancel().catch(() => undefined)
      this.deps.lane.agentTurn.end('cancelled')
    }
  }

  /** Turn-only interrupt via ACP session/cancel without withdrawing queued prompts or recycling the child. */
  interruptActiveTurn(): boolean {
    if (this.ended) {
      return false
    }
    if (this.active) {
      this.cancelForSteer(false)
      return true
    }
    if (this.deps.lane.openTurnId !== null && !this.deps.lane.agentTurn.endUnasked()) {
      this.deps.withdrawRequests()
      void this.deps.connection.cancel().catch(() => undefined)
      this.deps.lane.agentTurn.end('cancelled')
      return true
    }
    return false
  }

  whenIdle(signal?: AbortSignal, scope: 'all' | 'prompt' = 'all'): Promise<void> {
    const promptOnly = scope === 'prompt'
    const idle = () =>
      this.ended ||
      (!this.active && !this.steerCancel.is('recycling') && (promptOnly || !this.holdsSteers))
    return signal?.aborted || idle() ? Promise.resolve() : this.idleWaiters.wait(idle, signal)
  }

  /** A steer whose controls must run as a prompt first holds its place until released: Stop
   *  reaches it, and answers ahead of it are cancelled as they start, as for any newer steer. */
  holdSteer(): () => void {
    this.preparingSteers += 1
    this.cancelForSteer()
    return () => {
      this.preparingSteers -= 1
      this.steers.advance()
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
    if (!this.active && !this.steers.held && !this.steerCancel.is('recycling')) {
      this.start(send)
      return
    }
    this.steers.submit(send, mode)
  }

  /** The host owns compaction-message settlement; reuse its open command turn. */
  async compact(command: StructuredAgentSessionCommandRun): Promise<AgentSessionCommandAdmission> {
    if (this.active || this.steers.held || this.ended || this.steerCancel.is('recycling')) {
      throw new Error(`${this.deps.agentName} is still working`)
    }
    const { lane } = this.deps
    const agentTurn = lane.openTurnId
    // A backed-up journal admits the agent turn's end later; adopt the command after it.
    if (lane.agentTurn.end() && agentTurn !== null) {
      await lane.whenTurnLeaves(agentTurn)
      if (this.active || this.steers.held || this.ended || this.steerCancel.is('recycling')) {
        throw new Error(`${this.deps.agentName} is still working`)
      }
    }
    const send: Send = {
      clientMessageId: command.clientMessageId,
      prompt: acpCompactPrompt(command.instructions, this.deps.compactCommand),
      requestedAt: this.deps.now()
    }
    lane.beginCommand(command)
    this.stopAt = null
    try {
      const opened = lane.translator.openPrompt(
        send.clientMessageId,
        send.requestedAt,
        command.turnId
      )
      this.active = send
      this.run(send, opened.promptId)
    } catch (error) {
      lane.forgetCommand(command.turnId)
      throw error
    }
    return { state: 'accepted', providerIdentity: null }
  }

  accept(clientMessageId: string): void {
    this.steers.accept(clientMessageId)
  }

  /** Teardown rejects held steers; an unconfirmed active send remains unknown. */
  end(reason: string, cause?: Error): void {
    this.ended = true
    this.steers.end(reason, this.steerCancel.end())
    const active = this.active
    if (active && cause instanceof AcpAuthRequiredError) {
      this.agentFailed(active, cause)
    } else if (active) {
      this.steers.unknown(active.clientMessageId, reason)
    }
    this.active = null
    this.notifyIdle()
  }

  /** An earlier app's prompt to a kept agent: its answer ends the open turn; its send settles here. */
  adoptEarlier(id: string, answered: () => Promise<PromptResponse>, ...opening: AcpPromptOpening) {
    if (!this.active && !this.ended) {
      const at = this.deps.now()
      const opened = this.deps.lane.translator.openPrompt(id, at, ...opening)
      this.deps.lane.apply(opened.events)
      this.steers.unsettled.add(id)
      this.active = { clientMessageId: id, prompt: [], requestedAt: at, adopted: true }
      this.run(this.active, opened.promptId, answered())
    }
  }

  private start(send: Send): void {
    const { lane } = this.deps
    // A new message is not covered by a Stop of the agent's own earlier turn.
    this.stopAt = null
    this.active = send
    lane.agentTurn.end()
    const opened = lane.translator.openPrompt(send.clientMessageId, send.requestedAt)
    lane.apply(opened.events)
    this.run(send, opened.promptId)
  }

  private run(send: Send, promptId: string, earlier?: Promise<PromptResponse>): void {
    const { lane } = this.deps
    // Inject identity only for dialects that echo it on turn events.
    const meta = lane.translator.injectsPromptIdentity
      ? { promptId, requestId: promptId }
      : undefined
    const answered = earlier ?? this.deps.connection.prompt(send.prompt, meta)
    if (this.preparingSteers > 0) {
      this.cancelForSteer()
    } else {
      this.steers.advance()
    }
    answered.then(
      (result) => {
        if (this.active !== send) {
          return
        }
        const cancelled = this.stopAt !== null || this.steerCancel.isCancelled(send)
        lane.apply(
          lane.translator.promptResult(send.clientMessageId, result, this.deps.now(), cancelled)
        )
        this.accept(send.clientMessageId)
        this.finishAndRetireIfLost(send, lane.translator.failures.takeSessionLoss())
      },
      (error: unknown) => {
        if (this.active !== send || error instanceof AcpConnectionClosedError) {
          // Connection teardown owns unknown-send settlement.
          return
        }
        if (!(error instanceof AcpAgentError)) {
          // Unreadable replies fail the turn but allow the next send.
          lane.apply(
            lane.translator.promptFailed(
              send.clientMessageId,
              error instanceof Error ? error : new Error(String(error)),
              this.deps.now()
            )
          )
          this.accept(send.clientMessageId)
          this.finish(send)
          return
        }
        this.agentFailed(send, error)
      }
    )
  }

  private agentFailed(send: Send, error: AcpAgentError): void {
    const { lane } = this.deps
    const refusal = lane.translator.promptRefused(send.clientMessageId, error)
    // Also retires the proof of a model the agent turned out not to have.
    const noModel = this.deps.modelRefusal?.(error)
    if (refusal !== null) {
      const signedOut = lane.translator.authenticationRequired(error)
      this.steers.reject(send.clientMessageId, acpPromptRejection(refusal, signedOut, noModel))
    } else {
      lane.apply(lane.translator.promptFailed(send.clientMessageId, error, this.deps.now()))
      if (send.adopted) {
        this.accept(send.clientMessageId)
      }
    }
    this.finishAndRetireIfLost(send, lane.translator.sessionLost(error) ? error : undefined)
  }

  private finishAndRetireIfLost(send: Send, sessionLoss: Error | undefined): void {
    // Held steers must not reach the dead session.
    this.ended ||= sessionLoss !== undefined
    this.finish(send)
    if (sessionLoss) {
      this.deps.sessionLost(sessionLoss)
    }
  }

  private finish(send: Send): void {
    if (this.active === send) {
      this.active = null
      this.stopAt = null
    }
    this.steerCancel.clear(send)
    if (!this.ended && !this.steerCancel.is('recycling')) {
      this.steers.advance()
    }
    this.notifyIdle()
  }

  private cancelForSteer(armDeadline = true): void {
    const send = this.active
    if (!send) {
      return
    }
    this.deps.withdrawRequests()
    this.steerCancel.request(
      send,
      armDeadline,
      () => !this.ended && this.active === send && this.holdsSteers
    )
  }

  private notifyIdle(): void {
    this.idleWaiters.wake()
  }
}
