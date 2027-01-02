import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import type { AcpPromptCancel } from '../acp-dialects/acp-dialect'
import type { PromptResponse } from '../generated/acp-protocol.generated'
import { adoptSavedAcpPromptTurn } from '../journal/acp-saved-prompt-turn'
import { ACP_UNSENT_PROMPT, cancelledAcpPromptRefusal } from '../protocol/acp-prompt-request'
import { acpPromptTurnId, type AcpPromptOpening } from '../timeline/acp-prompt-turns'
import type { AcpSteerCancel } from './acp-steer-cancel'
import {
  settleAcpActiveAgentFailure,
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
  const refusal = cancel === 'steer' && cancelledAcpPromptRefusal(result)
  if (refusal) {
    settleAcpActiveAgentFailure(ctx.deps, ctx.sink, send, refusal)
    return
  }
  const nextTurn =
    !retire && !ctx.isEnded() && next ? acpPromptTurnId(next.clientMessageId) : undefined
  if (ctx.deps.dialect?.promptTaken && result.stopReason === 'cancelled') {
    const unsent = result === ACP_UNSENT_PROMPT
    if (lane.translator.prompts.take(clientMessageId).length > 0 || unsent) {
      // Never sent, it waits as any message a Stop withdrew. Sent and never shown as taken, only
      // the person may send it again.
      ctx.sink.reject(
        clientMessageId,
        unsent
          ? agentSessionFailureFact('cancelled', { neverReachedAgent: true })
          : agentSessionFailureFact('providerRejected'),
        unsent ? true : undefined
      )
    }
  }
  lane.apply(
    nextTurn !== undefined
      ? lane.translator.promptResult(clientMessageId, result, now(), cancel, nextTurn)
      : lane.translator.promptResult(clientMessageId, result, now(), cancel)
  )
  ctx.sink.accept(clientMessageId)
  // Only an answered prompt proves its turn ended; a failed one may leave the agent's turn running.
  withdrawPromptRequests(clientMessageId)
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
