import type { AcpPromptCancel } from '../acp-dialects/acp-dialect'
import type { PromptResponse, SessionUpdate } from '../generated/acp-protocol.generated'
import { acpPromptTurnId, type AcpPromptOpening } from '../timeline/acp-prompt-turns'
import { AcpAgentError, AcpConnectionClosedError } from '../transport/acp-errors'
import { AcpSteerReadPoint, type AcpSteerReadRequest } from './acp-steer-read-point'
import { AcpWaitingSteers } from './acp-waiting-steers'
import { createAcpBusyWaitObserver } from './acp-busy-wait-activity'
import {
  acceptAcpSteersInto,
  failAcpTurnKeepingSend,
  refuseAcpSteer,
  reissueAcpStopCancel,
  releaseAcpSteerGroup,
  settleAcpStoppedSteers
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
  acpFlightKeepsReplying,
  acpFlightTakesSteer,
  finishEndedAcpFlight,
  openAdoptedAcpPrompt,
  pickAcpCancel,
  requestAcpSteerCancel,
  settleAcpAnsweredPrompt,
  type AcpTurnFlightContext
} from './acp-turn-flight-context'
import { AcpQueueBoundary } from './acp-queue-boundary'

/** Owns the active prompt and the steers sent behind it, oldest first. The agent reads waiting
 *  steers together, so they share one turn: the first's, ended by the last one's answer. */
export class AcpTurnFlight {
  active: AcpInFlightTurn | null = null
  cancelPromoted: AcpPromptCancel | null = null
  /** Steers released into the active turn, oldest first; the last one's answer ends that turn. */
  joined: readonly AcpInFlightTurn[] = []
  private readonly readPoint = new AcpSteerReadPoint()
  readonly waiting = new AcpWaitingSteers(this.readPoint)
  readonly queueBoundary: AcpQueueBoundary

  constructor(private readonly ctx: AcpTurnFlightContext) {
    this.queueBoundary = new AcpQueueBoundary(ctx, this.readPoint, this)
  }

  /** Runs before an update or a card joins a turn, so the output answering a steer joins the
   *  steer's turn. Under a Stop it still ends a held answer, so the Stop's cancel goes again. */
  observe(event: SessionUpdate | AcpSteerReadRequest | undefined, sync = true): void {
    if (!event) {
      return
    }
    if (!this.isNotice(event) && this.readPoint.observe(event)) {
      this.releaseHeldAnswer()
    }
    if (sync) {
      this.queueBoundary.sync()
    } else if (!this.readPoint.atQueueBoundary) {
      this.queueBoundary.clear()
    }
  }

  /** Text outside the agent's replies, such as why it refused a steer, shows no model step. */
  private isNotice(event: SessionUpdate | AcpSteerReadRequest): boolean {
    return (
      this.ctx.deps.dialect?.steerReadEndsPrompt === true &&
      'sessionUpdate' in event &&
      event.sessionUpdate === 'agent_message_chunk' &&
      !event.messageId
    )
  }

  get running(): boolean {
    return this.active !== null || this.steering.length > 0
  }

  /** The steers sent behind the active prompt, oldest first. */
  get steering(): readonly AcpInFlightTurn[] {
    return this.waiting.list
  }

  canPromptSteer(): boolean {
    return acpFlightTakesSteer(this.ctx, this)
  }

  start(send: AcpTurnSend): void {
    // A queued send may start a prompt after the previous turn changed models.
    if (send.promptSelection) {
      send.answeringFor = send.promptSelection()
    }
    const entry = this.begin(send)
    const opened = openAcpPromptTurn(this.ctx.deps.lane, send)
    this.send(entry, opened.promptId)
    this.advanceActive(entry)
  }

  startCompact(send: AcpTurnSend, promptId: string, answered?: AcpEarlierPromptAnswer): void {
    const entry = this.begin(send)
    this.send(entry, promptId, answered)
    this.advanceActive(entry)
  }

  private begin(send: AcpTurnSend): AcpInFlightTurn {
    this.ctx.clearStop()
    this.queueBoundary.clear()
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
    this.queueBoundary.clear()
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
    this.active = entry
    this.send(entry, openAdoptedAcpPrompt(this.ctx, id, at, opening), answered)
    this.advanceActive(entry)
  }

  launchSteer(send: AcpTurnSend): void {
    this.queueBoundary.clear()
    const entry: AcpInFlightTurn = { send, sent: false }
    this.waiting.add(entry)
    this.readPoint.steerSent(this.steering.length === 1)
    this.send(entry, acpPromptTurnId(send.clientMessageId))
    // Ends the running prompt's held answer if the agent reads this steer at once.
    this.releaseHeldAnswer()
  }

  interruptActive(reason: AcpPromptCancel): void {
    this.queueBoundary.clear()
    if (this.steering.length > 0) {
      this.cancelPromoted = pickAcpCancel(this.cancelPromoted, reason)
    }
    this.cancelForSteer(reason)
  }

  cancelForSteer(reason: AcpPromptCancel = 'steer'): void {
    requestAcpSteerCancel(this.ctx, this, reason)
  }

  private send(entry: AcpInFlightTurn, promptId: string, earlier?: AcpEarlierPromptAnswer): void {
    const onResult = (result: PromptResponse): void => this.onResult(entry, result)
    const onError = (error: unknown): void => this.onError(entry, error)
    const isActive = (): boolean => this.active === entry && !this.ctx.isEnded()
    const busyObserver = createAcpBusyWaitObserver(this.ctx.deps, isActive, promptId)
    sendAcpTurnPrompt(this.ctx.deps, entry, promptId, { onResult, onError, busyObserver }, earlier)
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

  private advanceQueued(promptsDone = false): void {
    if (!this.ctx.steerCancel.is('recycling')) {
      this.ctx.advanceSteers()
    }
    this.ctx.notifyIdle(promptsDone)
  }

  /** Opens one turn for the first steer. The agent read the rest with it, so they join that turn,
   *  unless a cancel came first; the last one's answer ends it. Never runs under a Stop. */
  private promote(): void {
    const group = this.waiting.take()
    const last = group.at(-1)!
    this.active = group[0]!
    this.joined = group.slice(1)
    const interrupted = this.cancelPromoted
    this.cancelPromoted = null
    const answer = releaseAcpSteerGroup(this.ctx, group, interrupted !== null)
    if (answer) {
      if (answer.ok) {
        this.answerActive(answer.result, interrupted ?? undefined)
      } else {
        this.onError(last, answer.error)
      }
      return
    }
    if (interrupted !== null || this.ctx.isPreparingSteers()) {
      this.cancelForSteer(interrupted ?? 'steer')
      return
    }
    this.advanceQueued()
    this.queueBoundary.sync()
  }

  /** True under a Stop or a close: every waiting steer then settles once, not answered, and the
   *  active turn ends with the Stop still set (see settleAcpStoppedSteers); the tail clears it. */
  private settleStopped(): boolean {
    const end = this.ctx.stopCancel() === null ? null : settleAcpStoppedSteers(this.ctx, this)
    if (end === 'idle') {
      this.tail()
    } else if (end !== null && end !== 'waiting') {
      this.answerActive(end)
    }
    return end !== null
  }

  private onResult(entry: AcpInFlightTurn, result: PromptResponse): void {
    if (this.waiting.has(entry)) {
      this.onSteerAnswer(entry, { ok: true, result })
    } else if (this.active && entry === (this.joined.at(-1) ?? this.active)) {
      this.answerActive(result)
    } else {
      // A steer already released into the active turn, or one Stop settled.
      entry.spare = { ok: true, result }
    }
  }

  private answerActive(result: PromptResponse, forcedCancel?: AcpPromptCancel): void {
    const entry = this.active!
    if (this.keepsReplying(result)) {
      entry.settled = { ok: true, result }
      return
    }
    const lost = this.ctx.deps.lane.translator.failures.takeSessionLoss()
    // Under a Stop no waiting steer opens a turn, so none takes over this one's background work.
    const next = this.ctx.stopCancel() === null ? this.steering[0]?.send : undefined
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
      entry.spare = { ok: false, error }
      this.dropRefusedJoin(entry, error)
      return
    }
    if (this.dropRefusedJoin(entry, error)) {
      const last = this.joined.at(-1) ?? active
      if (last.spare?.ok) {
        this.answerActive(last.spare.result)
      } else if (last.spare) {
        this.onError(last, last.spare.error)
      }
      return
    }
    const loss =
      error instanceof AcpAgentError && entry === active
        ? settleAcpActiveAgentFailure(this.ctx.deps, this.ctx.sink, active.send, error)
        : failAcpTurnKeepingSend(this.ctx, active, error)
    this.finish(active, loss)
  }

  /** An agent that answers its prompts together refuses one steer alone; the rest still run. */
  private dropRefusedJoin(entry: AcpInFlightTurn, error: unknown): boolean {
    const refused =
      error instanceof AcpAgentError &&
      this.ctx.deps.dialect?.steerReadEndsPrompt === true &&
      !this.ctx.deps.lane.translator.sessionLost(error) &&
      this.joined.includes(entry)
    if (refused) {
      this.joined = this.joined.filter((joined) => joined !== entry)
    }
    return refused
  }

  private onSteerError(entry: AcpInFlightTurn, error: unknown): void {
    if (!(error instanceof AcpAgentError)) {
      this.onSteerAnswer(entry, { ok: false, error })
      return
    }
    this.waiting.remove(entry)
    if (refuseAcpSteer(this.ctx, entry, error) || this.settleStopped()) {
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
    this.readPoint.restoreBoundaryAfterRefusal()
    this.advanceQueued()
    this.queueBoundary.sync()
  }

  private keepsReplying(result: PromptResponse): boolean {
    return acpFlightKeepsReplying(this.ctx, this, this.readPoint.reached, result)
  }

  private releaseHeldAnswer(): void {
    const { active } = this
    const held = active?.settled ?? this.waiting.readAnswer(this.ctx, this)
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
    entry.settled = answer
    if (this.settleStopped()) {
      return
    }
    const { active } = this
    const ended = answer.ok && (active?.settled || answer.result.stopReason === 'end_turn')
    if (entry !== this.waiting.newest || !ended) {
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
    this.queueBoundary.sync()
  }

  private finish(entry: AcpInFlightTurn, sessionLoss?: Error): void {
    this.queueBoundary.reset()
    if (this.active === entry) {
      this.active = null
      this.joined = []
    }
    this.ctx.steerCancel.clear(entry.send)
    if (
      finishEndedAcpFlight(this.ctx, sessionLoss, () => {
        this.cancelPromoted = null
      })
    ) {
      return
    }
    reissueAcpStopCancel(this.ctx, this.waiting)
    if (this.steering.length === 0) {
      this.tail()
    } else if (!this.settleStopped()) {
      this.promote()
    }
  }

  private tail(): void {
    this.ctx.clearStop()
    this.cancelPromoted = null
    this.advanceQueued(true)
  }
}
