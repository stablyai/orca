import type { AcpPromptCancel, AcpTurnEnding } from '../acp-dialects/acp-dialect'
import type { PromptResponse } from '../generated/acp-protocol.generated'
import { adoptSavedAcpPromptTurn } from '../journal/acp-saved-prompt-turn'
import { cancelledAcpPromptRefusal } from '../protocol/acp-prompt-request'
import { acpPromptTurnId, type AcpPromptOpening } from '../timeline/acp-prompt-turns'
import type { AcpSteerCancel } from './acp-steer-cancel'
import {
  settleAcpActiveAgentFailure,
  type AcpConfirmedAnswer,
  type AcpInFlightTurn,
  type AcpTurnSettlementSink
} from './acp-structured-turn-settlement'
import type { AcpWaitingSteers } from './acp-waiting-steers'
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
  notifyIdle: (promptsDone?: boolean) => void
}

/** The active prompt, the steers waiting behind it, and a cancel to apply when they are promoted. */
export type AcpFlightSteers = {
  readonly active: AcpInFlightTurn | null
  readonly cancelPromoted: AcpPromptCancel | null
  readonly waiting: AcpWaitingSteers
}

/** A send can go to the agent now, behind the active prompt, to be read with the steers waiting. */
export function acpFlightTakesSteer(
  ctx: AcpTurnFlightContext,
  { active, waiting, cancelPromoted }: AcpFlightSteers
): boolean {
  return (
    ctx.deps.dialect?.promptSteers === true &&
    active?.sent === true &&
    !active.send.adopted &&
    // No steer joins a group that is being cancelled or has already been answered.
    !waiting.newest?.settled &&
    cancelPromoted === null &&
    ctx.stopCancel() === null &&
    !ctx.steerCancel.isCancelled(active.send) &&
    !ctx.isPreparingSteers() &&
    !ctx.isEnded()
  )
}

export const pickAcpCancel = (a: AcpPromptCancel | null, b: AcpPromptCancel): AcpPromptCancel =>
  a === 'stop' || b === 'stop' ? 'stop' : a === 'close' || b === 'close' ? 'close' : 'steer'

function answeredPromptCancel(
  ctx: AcpTurnFlightContext,
  send: AcpTurnSend,
  forced: AcpPromptCancel | undefined,
  lost: Error | undefined
): AcpPromptCancel | undefined {
  const stopCancel = lost ? 'stop' : ctx.stopCancel()
  return forced === undefined
    ? ctx.steerCancel.cause(send, stopCancel)
    : stopCancel !== null || forced !== 'steer'
      ? pickAcpCancel(stopCancel, forced)
      : ctx.holdsSteers()
        ? 'steer'
        : 'stop'
}

/** Ends an answered prompt's turn with the answer captured at arrival. */
export function settleAcpAnsweredPrompt(
  ctx: AcpTurnFlightContext,
  send: AcpTurnSend,
  answer: AcpConfirmedAnswer,
  next: AcpTurnSend | undefined,
  lost: Error | undefined,
  turnUsage?: AcpTurnEnding['turnUsage']
): void {
  const { lane, keepSessionAfterLoss, withdrawPromptRequests } = ctx.deps
  const { clientMessageId } = send
  const retire = !!lost && !keepSessionAfterLoss?.(lost)
  const refusal = answer.cancel === 'steer' && cancelledAcpPromptRefusal(answer.result)
  if (refusal) {
    settleAcpActiveAgentFailure(ctx.deps, ctx.sink, send, refusal)
    return
  }
  const nextTurn =
    !retire && !ctx.isEnded() && next ? acpPromptTurnId(next.clientMessageId) : undefined
  lane.apply(
    nextTurn !== undefined
      ? lane.translator.promptResult(
          clientMessageId,
          answer.result,
          answer.at,
          answer.cancel,
          nextTurn,
          turnUsage
        )
      : lane.translator.promptResult(
          clientMessageId,
          answer.result,
          answer.at,
          answer.cancel,
          undefined,
          turnUsage
        )
  )
  ctx.sink.accept(clientMessageId)
  // Only an answered prompt proves its turn ended; a failed one may leave the agent's turn running.
  withdrawPromptRequests(clientMessageId)
}

/** Settles an answered prompt after optional on-disk billing, keeping the answer confirmed for teardown. */
export function answerAcpPrompt(
  ctx: AcpTurnFlightContext,
  entry: AcpInFlightTurn,
  result: PromptResponse,
  forcedCancel: AcpPromptCancel | undefined,
  options: {
    keepsReplying: boolean
    next: () => AcpTurnSend | undefined
    isActive: () => boolean
    finish: (entry: AcpInFlightTurn, lost: Error | undefined) => void
  }
): void {
  if (options.keepsReplying) {
    entry.settled = { ok: true, result }
    return
  }
  if (entry.settlingUsage) {
    return
  }
  const translator = ctx.deps.lane.translator
  const lostAtArrival = translator.failures.takeSessionLoss()
  const answer: AcpConfirmedAnswer = {
    result,
    at: ctx.deps.now(),
    cancel: answeredPromptCancel(ctx, entry.send, forcedCancel, lostAtArrival)
  }
  const settle = (turnUsage?: AcpTurnEnding['turnUsage']): void => {
    entry.settlingUsage = undefined
    entry.confirmedAnswer = undefined
    const lost = lostAtArrival ?? translator.failures.takeSessionLoss()
    settleAcpAnsweredPrompt(ctx, entry.send, answer, options.next(), lost, turnUsage)
    options.finish(entry, lost)
  }
  if (!translator.turnUsage.available) {
    settle()
    return
  }
  entry.confirmedAnswer = answer
  entry.settlingUsage = true
  void translator.turnUsage.read(entry.usageSince ?? entry.send.requestedAt).then((turnUsage) => {
    if (!options.isActive()) {
      entry.settlingUsage = undefined
      entry.confirmedAnswer = undefined
      return
    }
    settle(turnUsage)
  })
}

/** Opens an adopted prompt's turn in the lane and returns its prompt id. */
export function openAdoptedAcpPrompt(
  ctx: AcpTurnFlightContext,
  id: string,
  at: number,
  opening: AcpPromptOpening
): string {
  const opened = ctx.deps.lane.translator.openPrompt(id, at, ...opening)
  ctx.deps.lane.apply(opened.events)
  adoptSavedAcpPromptTurn(ctx.deps.lane, id, at, opening)
  return opened.promptId
}

/** True when an agent answers a prompt a steer overlaps at once while its reply keeps streaming. */
export function acpFlightKeepsReplying(
  ctx: AcpTurnFlightContext,
  flight: Pick<AcpFlightSteers, 'waiting' | 'cancelPromoted'>,
  readPointReached: boolean,
  result: PromptResponse
): boolean {
  return (
    result.stopReason === 'end_turn' &&
    flight.waiting.newestUnanswered &&
    !readPointReached &&
    ctx.stopCancel() === null &&
    flight.cancelPromoted === null
  )
}

/** Retires an ended flight on session loss or normal end; returns true when the flight ended. */
export function finishEndedAcpFlight(
  ctx: AcpTurnFlightContext,
  sessionLoss: Error | undefined,
  clearCancelPromoted: () => void
): boolean {
  const retire = !!sessionLoss && !ctx.deps.keepSessionAfterLoss?.(sessionLoss)
  if (retire) {
    // Held steers must not reach the dead session.
    ctx.markEnded()
  }
  if (!ctx.isEnded()) {
    return false
  }
  ctx.clearStop()
  clearCancelPromoted()
  ctx.notifyIdle()
  if (retire) {
    ctx.deps.sessionLost(sessionLoss)
  }
  return true
}

/** Withdraws open interactive requests and cancels the active prompt for an incoming steer. */
export function requestAcpSteerCancel(
  ctx: AcpTurnFlightContext,
  flight: Pick<AcpFlightSteers, 'active'>,
  reason: AcpPromptCancel
): void {
  const send = flight.active?.send
  if (!send) {
    return
  }
  ctx.deps.withdrawRequests()
  ctx.steerCancel.request(
    send,
    reason,
    () => !ctx.isEnded() && flight.active?.send === send && ctx.holdsSteers()
  )
}
