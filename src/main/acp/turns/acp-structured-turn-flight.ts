import type { AcpPromptCancel } from '../acp-dialects/acp-dialect'
import type { PromptResponse } from '../generated/acp-protocol.generated'
import { adoptSavedAcpPromptTurn } from '../journal/acp-saved-prompt-turn'
import { acpPromptTurnId, type AcpPromptOpening } from '../timeline/acp-prompt-turns'
import { AcpAgentError, AcpConnectionClosedError } from '../transport/acp-errors'
import type { AcpSteerCancel } from './acp-steer-cancel'
import {
  openAcpPromptTurn,
  rejectAcpPreOpenSend,
  sendAcpTurnPrompt,
  settleAcpActiveAgentFailure,
  settleAcpUnexpectedError,
  type AcpEarlierPromptAnswer,
  type AcpInFlightTurn,
  type AcpTurnSettlementSink
} from './acp-structured-turn-settlement'
import type { AcpStructuredTurnsDeps, AcpTurnSend } from './acp-turn-dispatch-contract'

export type AcpTurnFlightContext = {
  deps: AcpStructuredTurnsDeps
  sink: AcpTurnSettlementSink
  steerCancel: AcpSteerCancel<AcpTurnSend>
  isEnded: () => boolean
  stopCancel: () => Exclude<AcpPromptCancel, 'steer'> | null
  isPreparingSteers: () => boolean
  holdsSteers: () => boolean
  markEnded: () => void
  clearStop: () => void
  advanceSteers: () => void
  notifyIdle: () => void
}

const pickCancel = (a: AcpPromptCancel | null, b: AcpPromptCancel): AcpPromptCancel =>
  a === 'stop' || b === 'stop' ? 'stop' : a === 'close' || b === 'close' ? 'close' : 'steer'

/** Owns the active prompt and at most one overlapping steer on the wire. */
export class AcpTurnFlight {
  active: AcpInFlightTurn | null = null
  steering: AcpInFlightTurn | null = null
  cancelPromoted: AcpPromptCancel | null = null

  constructor(private readonly ctx: AcpTurnFlightContext) {}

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
      !this.active.send.adopted &&
      this.steering === null &&
      this.ctx.stopCancel() === null &&
      !this.ctx.steerCancel.isCancelled(this.active.send) &&
      !this.ctx.isPreparingSteers() &&
      !this.ctx.isEnded()
    )
  }

  start(send: AcpTurnSend): void {
    this.ctx.clearStop()
    this.cancelPromoted = null
    const entry: AcpInFlightTurn = { send, sent: false }
    this.active = entry
    const opened = openAcpPromptTurn(this.ctx.deps.lane, send)
    this.send(entry, opened.promptId)
    this.advanceActive(entry)
  }

  startCompact(send: AcpTurnSend, promptId: string): void {
    this.ctx.clearStop()
    this.cancelPromoted = null
    const entry: AcpInFlightTurn = { send, sent: false }
    this.active = entry
    this.send(entry, promptId)
    this.advanceActive(entry)
  }

  canAdoptSteer(): boolean {
    return this.promptSteers && this.active !== null && this.steering === null
  }

  adoptEarlier(id: string, answered: AcpEarlierPromptAnswer, ...opening: AcpPromptOpening): void {
    const at = this.ctx.deps.now()
    if (this.active !== null) {
      const entry: AcpInFlightTurn = {
        send: { clientMessageId: id, prompt: [], requestedAt: at, adopted: true },
        sent: true
      }
      this.steering = entry
      this.send(entry, acpPromptTurnId(id), answered)
      return
    }
    const opened = this.ctx.deps.lane.translator.openPrompt(id, at, ...opening)
    this.ctx.deps.lane.apply(opened.events)
    adoptSavedAcpPromptTurn(this.ctx.deps.lane, id, at, opening)
    const entry: AcpInFlightTurn = {
      send: { clientMessageId: id, prompt: [], requestedAt: at, adopted: true },
      sent: true
    }
    this.active = entry
    this.send(entry, opened.promptId, answered)
    this.advanceActive(entry)
  }

  launchSteer(send: AcpTurnSend): void {
    const entry: AcpInFlightTurn = { send, sent: false }
    this.steering = entry
    this.send(entry, acpPromptTurnId(send.clientMessageId))
  }

  interruptActive(reason: AcpPromptCancel): void {
    if (this.steering !== null) {
      this.cancelPromoted = pickCancel(this.cancelPromoted, reason)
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
    if (!this.ctx.steerCancel.is('recycling')) {
      this.ctx.advanceSteers()
    }
    this.ctx.notifyIdle()
  }

  private onResult(
    entry: AcpInFlightTurn,
    result: PromptResponse,
    forcedCancel?: AcpPromptCancel
  ): void {
    if (this.steering === entry) {
      entry.settled = { ok: true, result }
      return
    }
    if (this.active !== entry) {
      return
    }
    const { lane, now } = this.ctx.deps
    const lost = lane.translator.failures.takeSessionLoss()
    const retire = !!lost && !this.ctx.deps.keepSessionAfterLoss?.(lost)
    const stopCancel = lost ? 'stop' : this.ctx.stopCancel()
    const cancel =
      forcedCancel === undefined
        ? this.ctx.steerCancel.cause(entry.send, stopCancel)
        : stopCancel !== null || forcedCancel !== 'steer'
          ? pickCancel(stopCancel, forcedCancel)
          : this.ctx.holdsSteers()
            ? 'steer'
            : 'stop'
    const nextTurn =
      !retire && !this.ctx.isEnded() && this.steering !== null
        ? acpPromptTurnId(this.steering.send.clientMessageId)
        : undefined
    const { clientMessageId } = entry.send
    lane.apply(
      nextTurn !== undefined
        ? lane.translator.promptResult(clientMessageId, result, now(), cancel, nextTurn)
        : lane.translator.promptResult(clientMessageId, result, now(), cancel)
    )
    this.ctx.sink.accept(clientMessageId)
    // Only an answered prompt proves its turn ended; a failed one may leave the agent's turn running.
    this.ctx.deps.withdrawPromptRequests(clientMessageId)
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
    if (!this.ctx.steerCancel.is('recycling')) {
      this.ctx.advanceSteers()
    }
    this.ctx.notifyIdle()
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
    if (!this.ctx.steerCancel.is('recycling')) {
      this.ctx.advanceSteers()
    }
    this.ctx.notifyIdle()
  }
}
