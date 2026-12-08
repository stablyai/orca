import type { AcpPromptCancel } from '../acp-dialects/acp-dialect'
import type { PromptResponse, SessionUpdate } from '../generated/acp-protocol.generated'
import { adoptSavedAcpPromptTurn } from '../journal/acp-saved-prompt-turn'
import { acpPromptTurnId, type AcpPromptOpening } from '../timeline/acp-prompt-turns'
import { AcpAgentError, AcpConnectionClosedError } from '../transport/acp-errors'
import { AcpSteerReadPoint } from './acp-steer-read-point'
import {
  openAcpPromptTurn,
  rejectAcpPreOpenSend,
  sendAcpTurnPrompt,
  settleAcpActiveAgentFailure,
  settleAcpUnexpectedError,
  type AcpEarlierPromptAnswer,
  type AcpInFlightTurn
} from './acp-structured-turn-settlement'
import type { AcpTurnSend } from './acp-turn-dispatch-contract'
import {
  pickAcpCancel,
  settleAcpAnsweredPrompt,
  type AcpTurnFlightContext
} from './acp-turn-flight-context'

/** Owns the active prompt and at most one overlapping steer on the wire. */
export class AcpTurnFlight {
  active: AcpInFlightTurn | null = null
  steering: AcpInFlightTurn | null = null
  cancelPromoted: AcpPromptCancel | null = null
  private readonly readPoint = new AcpSteerReadPoint()

  constructor(private readonly ctx: AcpTurnFlightContext) {}

  /** Runs before the update joins a turn, so the output answering a steer joins the steer's. */
  observeUpdate(update: SessionUpdate | undefined): void {
    if (update && this.readPoint.observe(update)) {
      this.releaseHeldAnswer()
    }
  }

  get running(): boolean {
    return this.active !== null || this.steering !== null
  }

  private get promptSteers(): boolean {
    return this.ctx.deps.dialect?.promptSteers === true
  }

  canPromptSteer(): boolean {
    return (
      this.promptSteers &&
      this.active !== null &&
      this.active.sent &&
      this.steering === null &&
      this.ctx.stopCancel() === null &&
      !this.ctx.steerCancel.isCancelled(this.active.send) &&
      !this.ctx.isPreparingSteers() &&
      !this.ctx.isEnded()
    )
  }

  start(send: AcpTurnSend): void {
    const entry = this.begin(send)
    const opened = openAcpPromptTurn(this.ctx.deps.lane, send)
    this.send(entry, opened.promptId)
    this.advanceActive(entry)
  }

  startCompact(send: AcpTurnSend, promptId: string): void {
    const entry = this.begin(send)
    this.send(entry, promptId)
    this.advanceActive(entry)
  }

  private begin(send: AcpTurnSend): AcpInFlightTurn {
    this.ctx.clearStop()
    this.cancelPromoted = null
    this.readPoint.promptStarted()
    this.active = { send, sent: false }
    return this.active
  }

  canAdoptSteer(): boolean {
    return this.promptSteers && this.active !== null && this.steering === null
  }

  adoptEarlier(id: string, answered: AcpEarlierPromptAnswer, ...opening: AcpPromptOpening): void {
    const at = this.ctx.deps.now()
    const entry: AcpInFlightTurn = {
      send: { clientMessageId: id, prompt: [], requestedAt: at, adopted: true },
      sent: true
    }
    if (this.active !== null) {
      this.steering = entry
      this.send(entry, acpPromptTurnId(id), answered)
      return
    }
    const opened = this.ctx.deps.lane.translator.openPrompt(id, at, ...opening)
    this.ctx.deps.lane.apply(opened.events)
    adoptSavedAcpPromptTurn(this.ctx.deps.lane, id, at, opening)
    this.readPoint.promptAdopted()
    this.active = entry
    this.send(entry, opened.promptId, answered)
    this.advanceActive(entry)
  }

  launchSteer(send: AcpTurnSend): void {
    const entry: AcpInFlightTurn = { send, sent: false }
    this.steering = entry
    this.readPoint.steerSent()
    this.send(entry, acpPromptTurnId(send.clientMessageId))
  }

  interruptActive(reason: AcpPromptCancel): void {
    if (this.steering !== null) {
      this.cancelPromoted = pickAcpCancel(this.cancelPromoted, reason)
    }
    this.cancelForSteer(reason)
  }

  cancelForSteer(reason: AcpPromptCancel = 'steer'): void {
    const send = this.active?.send
    if (!send) {
      return
    }
    this.ctx.deps.withdrawRequests()
    this.ctx.steerCancel.request(
      send,
      reason,
      () => !this.ctx.isEnded() && this.active?.send === send && this.ctx.holdsSteers()
    )
  }

  private send(entry: AcpInFlightTurn, promptId: string, earlier?: AcpEarlierPromptAnswer): void {
    sendAcpTurnPrompt(
      this.ctx.deps,
      entry,
      promptId,
      {
        onResult: (result) => this.onResult(entry, result),
        onError: (error) => this.onError(entry, error)
      },
      earlier
    )
  }

  private advanceActive(entry: AcpInFlightTurn): void {
    if (this.active !== entry || this.ctx.isEnded() || this.ctx.steerCancel.is('recycling')) {
      return
    }
    if (this.ctx.isPreparingSteers()) {
      this.cancelForSteer()
    } else {
      this.ctx.advanceSteers()
    }
  }

  private advanceQueued(): void {
    if (!this.ctx.steerCancel.is('recycling')) {
      this.ctx.advanceSteers()
    }
    this.ctx.notifyIdle()
  }

  private promote(entry: AcpInFlightTurn): void {
    this.active = entry
    openAcpPromptTurn(this.ctx.deps.lane, entry.send)
    const interrupted = this.cancelPromoted
    this.cancelPromoted = null
    if (entry.settled) {
      const settled = entry.settled
      entry.settled = undefined
      if (settled.ok) {
        this.onResult(entry, settled.result, interrupted ?? undefined)
      } else {
        this.onError(entry, settled.error)
      }
      return
    }
    const stopCancel = this.ctx.stopCancel()
    if (
      interrupted === 'stop' ||
      (stopCancel === null && (interrupted !== null || this.ctx.isPreparingSteers()))
    ) {
      this.cancelForSteer(interrupted ?? 'steer')
      return
    }
    if (stopCancel !== null) {
      // Re-issue cancel in case the first notification landed before the agent picked up this prompt.
      this.ctx.deps.withdrawRequests()
      void this.ctx.deps.connection.cancel().catch(() => undefined)
      return
    }
    this.advanceQueued()
  }

  private onResult(
    entry: AcpInFlightTurn,
    result: PromptResponse,
    forcedCancel?: AcpPromptCancel
  ): void {
    if (this.steering === entry) {
      this.onSteerResult(entry, result)
      return
    }
    if (this.active !== entry) {
      return
    }
    if (this.keepsReplying(result)) {
      entry.settled = { ok: true, result }
      return
    }
    const lost = this.ctx.deps.lane.translator.failures.takeSessionLoss()
    settleAcpAnsweredPrompt(this.ctx, entry.send, result, this.steering?.send, lost, forcedCancel)
    this.finish(entry, lost)
  }

  private onError(entry: AcpInFlightTurn, error: unknown): void {
    if (error instanceof AcpConnectionClosedError) {
      // Connection teardown owns unknown-send settlement.
      return
    }
    if (this.steering === entry) {
      this.onSteerError(entry, error)
      return
    }
    if (this.active !== entry) {
      return
    }
    if (!(error instanceof AcpAgentError)) {
      // Unreadable replies fail the turn but allow the next send.
      settleAcpUnexpectedError(this.ctx.deps, entry.send.clientMessageId, error)
      this.ctx.sink.accept(entry.send.clientMessageId)
      this.finish(entry)
      return
    }
    const loss = settleAcpActiveAgentFailure(this.ctx.deps, this.ctx.sink, entry.send, error)
    this.finish(entry, loss)
  }

  private onSteerError(entry: AcpInFlightTurn, error: unknown): void {
    if (!(error instanceof AcpAgentError)) {
      entry.settled = { ok: false, error }
      this.releaseHeldAnswer()
      return
    }
    this.steering = null
    rejectAcpPreOpenSend(this.ctx.deps, this.ctx.sink, entry.send.clientMessageId, error)
    if (
      this.ctx.deps.lane.translator.sessionLost(error) &&
      !this.ctx.deps.keepSessionAfterLoss?.(error)
    ) {
      this.ctx.markEnded()
      this.ctx.notifyIdle()
      this.ctx.deps.sessionLost(error)
      return
    }
    this.releaseHeldAnswer()
    this.advanceQueued()
  }

  /** The agent answers a prompt a steer overlaps at once, while its reply goes on streaming. */
  private keepsReplying(result: PromptResponse): boolean {
    return (
      result.stopReason === 'end_turn' &&
      this.steering !== null &&
      !this.steering.settled &&
      !this.readPoint.reached &&
      this.ctx.stopCancel() === null &&
      this.cancelPromoted === null
    )
  }

  private releaseHeldAnswer(): void {
    const { active } = this
    const held = active?.settled
    if (active && held?.ok && !this.ctx.isEnded() && !this.keepsReplying(held.result)) {
      active.settled = undefined
      this.onResult(active, held.result)
    }
  }

  /** Answered before its own reply began: the running turn took the steer in. */
  private onSteerResult(entry: AcpInFlightTurn, result: PromptResponse): void {
    const { active } = this
    if (!active?.settled && result.stopReason !== 'end_turn') {
      entry.settled = { ok: true, result }
      return
    }
    this.steering = null
    const { clientMessageId } = entry.send
    // A Stop may come before the agent reads the steer.
    const read = result.stopReason === 'end_turn' && this.ctx.stopCancel() === null
    const turn =
      read && active && this.ctx.deps.lane.promptTurnIdentity(active.send.clientMessageId)
    this.ctx.sink.accept(clientMessageId, turn || undefined)
    if (active?.settled) {
      // Both prompts end here; the later answer says how, such as a Stop's.
      active.settled = undefined
      this.onResult(active, result)
      return
    }
    this.advanceQueued()
  }

  private finish(entry: AcpInFlightTurn, sessionLoss?: Error): void {
    const retire = sessionLoss && !this.ctx.deps.keepSessionAfterLoss?.(sessionLoss)
    if (retire) {
      // Held steers must not reach the dead session.
      this.ctx.markEnded()
    }
    if (this.active === entry) {
      this.active = null
    }
    this.ctx.steerCancel.clear(entry.send)
    if (this.ctx.isEnded()) {
      this.ctx.clearStop()
      this.cancelPromoted = null
      this.ctx.notifyIdle()
      if (retire) {
        this.ctx.deps.sessionLost(sessionLoss)
      }
      return
    }
    if (this.steering) {
      const promoted = this.steering
      this.steering = null
      this.promote(promoted)
      return
    }
    this.ctx.clearStop()
    this.cancelPromoted = null
    this.advanceQueued()
  }
}
