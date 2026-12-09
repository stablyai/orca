import type { AcpPromptCancel } from '../acp-dialects/acp-dialect'
import type { PromptResponse, SessionUpdate } from '../generated/acp-protocol.generated'
import { adoptSavedAcpPromptTurn } from '../journal/acp-saved-prompt-turn'
import { acpPromptTurnId, type AcpPromptOpening } from '../timeline/acp-prompt-turns'
import { AcpAgentError, AcpConnectionClosedError } from '../transport/acp-errors'
import { AcpSteerReadPoint } from './acp-steer-read-point'
import { AcpWaitingSteers } from './acp-waiting-steers'
import {
  acceptAcpSteersInto,
  failAcpTurnKeepingSend,
  refuseAcpSteer,
  releaseAcpSteerGroup
} from './acp-steer-group'
import {
  openAcpPromptTurn,
  sendAcpTurnPrompt,
  settleAcpActiveAgentFailure,
  type AcpEarlierPromptAnswer,
  type AcpInFlightTurn
} from './acp-structured-turn-settlement'
import type { AcpTurnSend } from './acp-turn-dispatch-contract'
import {
  pickAcpCancel,
  settleAcpAnsweredPrompt,
  type AcpTurnFlightContext
} from './acp-turn-flight-context'

/** Owns the active prompt and the steers sent behind it, oldest first. The agent reads waiting
 *  steers together, so they share one turn: the first's, ended by the last one's answer. */
export class AcpTurnFlight {
  active: AcpInFlightTurn | null = null
  cancelPromoted: AcpPromptCancel | null = null
  /** Steers released into the active turn, oldest first; the last one's answer ends that turn. */
  joined: readonly AcpInFlightTurn[] = []
  private readonly readPoint = new AcpSteerReadPoint()
  readonly waiting = new AcpWaitingSteers()

  constructor(private readonly ctx: AcpTurnFlightContext) {}

  /** Runs before the update joins a turn, so the output answering a steer joins the steer's. */
  observeUpdate(update: SessionUpdate | undefined): void {
    if (update && this.readPoint.observe(update)) {
      this.releaseHeldAnswer()
    }
  }

  get running(): boolean {
    return this.active !== null || this.steering.length > 0
  }

  /** The steers sent behind the active prompt, oldest first. */
  get steering(): readonly AcpInFlightTurn[] {
    return this.waiting.list
  }

  canPromptSteer(): boolean {
    return (
      this.ctx.deps.dialect?.promptSteers === true &&
      this.active?.sent === true &&
      !this.active.send.adopted &&
      // No steer joins a group that is being cancelled or has already been answered.
      !this.waiting.newest?.settled &&
      this.cancelPromoted === null &&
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
    this.joined = []
    this.readPoint.promptStarted()
    this.active = { send, sent: false }
    return this.active
  }

  canAdoptSteer(): boolean {
    return this.ctx.deps.dialect?.promptSteers === true && this.active !== null
  }

  adoptEarlier(id: string, answered: AcpEarlierPromptAnswer, ...opening: AcpPromptOpening): void {
    const at = this.ctx.deps.now()
    const entry: AcpInFlightTurn = {
      send: { clientMessageId: id, prompt: [], requestedAt: at, adopted: true },
      sent: true
    }
    if (this.active !== null) {
      this.waiting.add(entry)
      this.send(entry, acpPromptTurnId(id), answered)
      return
    }
    const opened = this.ctx.deps.lane.translator.openPrompt(id, at, ...opening)
    this.ctx.deps.lane.apply(opened.events)
    adoptSavedAcpPromptTurn(this.ctx.deps.lane, id, at, opening)
    this.active = entry
    this.send(entry, opened.promptId, answered)
    this.advanceActive(entry)
  }

  launchSteer(send: AcpTurnSend): void {
    const entry: AcpInFlightTurn = { send, sent: false }
    this.waiting.add(entry)
    this.readPoint.steerSent(this.steering.length === 1)
    this.send(entry, acpPromptTurnId(send.clientMessageId))
  }

  interruptActive(reason: AcpPromptCancel): void {
    if (this.steering.length > 0) {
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

  /** Opens one turn for the first steer. The agent read the rest with it, so they join that turn,
   *  unless a cancel came first; the last one's answer ends it. */
  private promote(): void {
    const group = this.waiting.take()
    const last = group.at(-1)!
    this.active = group[0]!
    this.joined = group.slice(1)
    const interrupted = this.cancelPromoted
    this.cancelPromoted = null
    const stopCancel = this.ctx.stopCancel()
    const cancelling = interrupted !== null || stopCancel !== null
    const answer = releaseAcpSteerGroup(this.ctx, group, cancelling)
    if (answer) {
      if (answer.ok) {
        this.answerActive(answer.result, interrupted ?? undefined)
      } else {
        this.onError(last, answer.error)
      }
      return
    }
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

  private onResult(entry: AcpInFlightTurn, result: PromptResponse): void {
    if (this.waiting.has(entry)) {
      this.onSteerAnswer(entry, { ok: true, result })
    } else if (this.active && entry === (this.joined.at(-1) ?? this.active)) {
      this.answerActive(result)
    }
    // Otherwise a steer already released into the active turn, or one Stop settled: no-op.
  }

  private answerActive(result: PromptResponse, forcedCancel?: AcpPromptCancel): void {
    const entry = this.active!
    if (this.keepsReplying(result)) {
      entry.settled = { ok: true, result }
      return
    }
    const lost = this.ctx.deps.lane.translator.failures.takeSessionLoss()
    const next = this.steering[0]?.send
    settleAcpAnsweredPrompt(this.ctx, entry.send, result, next, lost, forcedCancel)
    this.finish(entry, lost)
  }

  private onError(entry: AcpInFlightTurn, error: unknown): void {
    if (error instanceof AcpConnectionClosedError) {
      // Connection teardown owns unknown-send settlement.
      return
    }
    if (this.waiting.has(entry)) {
      this.onSteerError(entry, error)
      return
    }
    const { active } = this
    // Only the answer that ends the active turn counts: the last steer released into it, if any.
    if (!active || entry !== (this.joined.at(-1) ?? active)) {
      return
    }
    const loss =
      error instanceof AcpAgentError && entry === active
        ? settleAcpActiveAgentFailure(this.ctx.deps, this.ctx.sink, active.send, error)
        : failAcpTurnKeepingSend(this.ctx, active, error)
    this.finish(active, loss)
  }

  private onSteerError(entry: AcpInFlightTurn, error: unknown): void {
    if (!(error instanceof AcpAgentError)) {
      this.onSteerAnswer(entry, { ok: false, error })
      return
    }
    this.waiting.remove(entry)
    if (refuseAcpSteer(this.ctx, entry, error)) {
      return
    }
    const { newest } = this.waiting
    if (newest) {
      // The steer before the refused one is now the last; an answer it holds counts as the last's.
      if (newest.settled) {
        this.onSteerAnswer(newest, newest.settled)
      }
      return
    }
    this.releaseHeldAnswer()
    this.advanceQueued()
  }

  /** The agent answers a prompt a steer overlaps at once, while its reply goes on streaming. */
  private keepsReplying(result: PromptResponse): boolean {
    return (
      result.stopReason === 'end_turn' &&
      this.waiting.newestUnanswered &&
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
      this.answerActive(held.result)
    }
  }

  /** An earlier steer's answer waits for the last one's. The last one answered before its own
   *  reply began: the running turn took every waiting steer in. */
  private onSteerAnswer(
    entry: AcpInFlightTurn,
    answer: NonNullable<AcpInFlightTurn['settled']>
  ): void {
    const { active } = this
    const ended = answer.ok && (active?.settled || answer.result.stopReason === 'end_turn')
    if (entry !== this.waiting.newest || !ended) {
      entry.settled = answer
      this.releaseHeldAnswer()
      return
    }
    acceptAcpSteersInto(this.ctx, this.waiting.take(), active, answer.result)
    if (active?.settled) {
      // Both prompts end here; the later answer says how, such as a Stop's.
      active.settled = undefined
      this.answerActive(answer.result)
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
      this.joined = []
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
    if (this.steering.length > 0) {
      this.promote()
      return
    }
    this.ctx.clearStop()
    this.cancelPromoted = null
    this.advanceQueued()
  }
}
