import type { AcpPromptCancel } from '../acp-dialects/acp-dialect'
import type { PromptResponse } from '../generated/acp-protocol.generated'
import { acpPromptTurnId } from '../timeline/acp-prompt-turns'
import type { AcpSteerCancel } from './acp-steer-cancel'
import type { AcpInFlightTurn, AcpTurnSettlementSink } from './acp-structured-turn-settlement'
import type { AcpWaitingSteers } from './acp-waiting-steers'
import type { AcpStructuredTurnsDeps, AcpTurnSend } from './acp-turn-dispatch-contract'

export type AcpTurnFlightContext = {
  deps: AcpStructuredTurnsDeps
  sink: AcpTurnSettlementSink
  steerCancel: AcpSteerCancel<AcpTurnSend | string>
  isEnded: () => boolean
  stopCancel: () => Exclude<AcpPromptCancel, 'steer'> | null
  isPreparingSteers: () => boolean
  holdsSteers: () => boolean
  markEnded: () => void
  clearStop: () => void
  advanceSteers: () => void
  notifyIdle: () => void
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

/** Ends an answered prompt's turn. `forced`: the interrupt it was promoted under. */
export function settleAcpAnsweredPrompt(
  ctx: AcpTurnFlightContext,
  send: AcpTurnSend,
  result: PromptResponse,
  next: AcpTurnSend | undefined,
  lost: Error | undefined,
  forced: AcpPromptCancel | undefined
): void {
  const { lane, now, keepSessionAfterLoss, withdrawPromptRequests } = ctx.deps
  const { clientMessageId } = send
  const retire = !!lost && !keepSessionAfterLoss?.(lost)
  const stopCancel = lost ? 'stop' : ctx.stopCancel()
  const cancel =
    forced === undefined
      ? ctx.steerCancel.cause(send, stopCancel)
      : stopCancel !== null || forced !== 'steer'
        ? pickAcpCancel(stopCancel, forced)
        : ctx.holdsSteers()
          ? 'steer'
          : 'stop'
  const nextTurn =
    !retire && !ctx.isEnded() && next ? acpPromptTurnId(next.clientMessageId) : undefined
  lane.apply(
    nextTurn !== undefined
      ? lane.translator.promptResult(clientMessageId, result, now(), cancel, nextTurn)
      : lane.translator.promptResult(clientMessageId, result, now(), cancel)
  )
  ctx.sink.accept(clientMessageId)
  // Only an answered prompt proves its turn ended; a failed one may leave the agent's turn running.
  withdrawPromptRequests(clientMessageId)
}

export function keepsReplying(
  ctx: AcpTurnFlightContext,
  flight: AcpFlightSteers,
  reached: boolean,
  result: PromptResponse
): boolean {
  return (
    result.stopReason === 'end_turn' &&
    flight.waiting.newestUnanswered &&
    !reached &&
    ctx.stopCancel() === null &&
    flight.cancelPromoted === null
  )
}
