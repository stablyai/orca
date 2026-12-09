import type { PromptResponse } from '../generated/acp-protocol.generated'
import { AcpAgentError } from '../transport/acp-errors'
import {
  openAcpPromptTurn,
  rejectAcpPreOpenSend,
  settleAcpUnexpectedError,
  type AcpInFlightTurn
} from './acp-structured-turn-settlement'
import type { AcpTurnFlightContext } from './acp-turn-flight-context'

/** Opens one turn for steers the agent read together: the first's. The rest join it unless a cancel
 *  came first. Returns the last one's held answer, which ends that turn; earlier ones' are dropped. */
export function releaseAcpSteerGroup(
  ctx: AcpTurnFlightContext,
  group: readonly AcpInFlightTurn[],
  cancelling: boolean
): AcpInFlightTurn['settled'] {
  const first = group[0]!
  openAcpPromptTurn(ctx.deps.lane, first.send)
  const answer = group.at(-1)!.settled
  for (const entry of group) {
    entry.settled = undefined
  }
  const cancelled = cancelling || (answer?.ok && answer.result.stopReason === 'cancelled')
  const turn = cancelled ? null : ctx.deps.lane.promptTurnIdentity(first.send.clientMessageId)
  for (const entry of group.slice(1)) {
    ctx.sink.accept(entry.send.clientMessageId, turn ?? undefined)
  }
  return answer
}

/** Settles steers the running turn took in, joined to it when the last one's answer shows the agent
 *  read them; a Stop may come first. */
export function acceptAcpSteersInto(
  ctx: AcpTurnFlightContext,
  steers: readonly AcpInFlightTurn[],
  active: AcpInFlightTurn | null,
  result: PromptResponse
): void {
  const read = result.stopReason === 'end_turn' && ctx.stopCancel() === null
  const turn = read && active && ctx.deps.lane.promptTurnIdentity(active.send.clientMessageId)
  for (const steer of steers) {
    ctx.sink.accept(steer.send.clientMessageId, turn || undefined)
  }
}

/** Fails the active turn but keeps its prompt sent: an unreadable reply, or any error on the last
 *  steer released into it, which the agent had read. Returns a session loss, if any. */
export function failAcpTurnKeepingSend(
  ctx: AcpTurnFlightContext,
  active: AcpInFlightTurn,
  error: unknown
): Error | undefined {
  settleAcpUnexpectedError(ctx.deps, active.send.clientMessageId, error)
  ctx.sink.accept(active.send.clientMessageId)
  return error instanceof AcpAgentError && ctx.deps.lane.translator.sessionLost(error)
    ? error
    : undefined
}

/** Rejects a steer the agent refused before reading it. True when the refusal lost the session,
 *  which then ends, unless the dialect keeps sessions past such a loss. */
export function refuseAcpSteer(
  ctx: AcpTurnFlightContext,
  entry: AcpInFlightTurn,
  error: AcpAgentError
): boolean {
  rejectAcpPreOpenSend(ctx.deps, ctx.sink, entry.send.clientMessageId, error)
  if (!ctx.deps.lane.translator.sessionLost(error) || ctx.deps.keepSessionAfterLoss?.(error)) {
    return false
  }
  ctx.markEnded()
  ctx.notifyIdle()
  ctx.deps.sessionLost(error)
  return true
}
