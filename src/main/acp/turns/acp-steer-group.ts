import type { AgentJournalNotAnswered } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { PromptResponse } from '../generated/acp-protocol.generated'
import { AcpAgentError } from '../transport/acp-errors'
import {
  openAcpPromptTurn,
  rejectAcpPreOpenSend,
  settleAcpUnexpectedError,
  type AcpInFlightTurn
} from './acp-structured-turn-settlement'
import {
  pickAcpCancel,
  type AcpFlightSteers,
  type AcpTurnFlightContext
} from './acp-turn-flight-context'
import type { AcpWaitingSteers } from './acp-waiting-steers'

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
    entry.spare = entry.settled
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

export function stoppedSteerMarker(
  stop: AgentJournalNotAnswered | null,
  { waiting, cancelPromoted }: AcpFlightSteers
): AgentJournalNotAnswered | undefined {
  if (stop === null || waiting.read) {
    return undefined
  }
  return pickAcpCancel(stop, cancelPromoted ?? 'steer') === 'close' ? 'close' : 'stop'
}

/** Under a Stop or a close nothing is promoted. Once the active prompt is done (answered, or its
 *  end_turn held) and the newest steer has answered in any way but a refusal, or none waits, every
 *  waiting steer settles once, the first included: accepted, since the agent keeps them, in no
 *  turn, and marked not answered unless the agent read them before it. A Stop outranks a permission change's cancel and a close.
 *  Returns the answer that ends the active turn, which is still running with its end_turn held:
 *  the newest steer's answer, or the held end_turn when that one failed. 'idle' when the active
 *  prompt already ended under the Stop; 'waiting' while an answer is still to come. */
export function settleAcpStoppedSteers(
  ctx: AcpTurnFlightContext,
  flight: AcpFlightSteers
): PromptResponse | 'idle' | 'waiting' {
  const { active, waiting } = flight
  const { newest } = waiting
  if ((newest && !newest.settled) || (active && !active.settled)) {
    return 'waiting'
  }
  const notAnswered = stoppedSteerMarker(ctx.stopCancel(), flight)
  for (const steer of waiting.take()) {
    ctx.sink.accept(steer.send.clientMessageId, undefined, notAnswered)
  }
  if (!active) {
    return 'idle'
  }
  const end = newest?.settled?.ok ? newest.settled : active.settled
  active.settled = undefined
  // Only an answer the active prompt kept replying past is held, so this is always one.
  return end?.ok ? end.result : 'idle'
}

/** The active prompt ended under a Stop before the newest steer answered. The Stop's cancel may
 *  have landed before the agent took a steer in, so it goes again, as before this change. */
export function reissueAcpStopCancel(ctx: AcpTurnFlightContext, waiting: AcpWaitingSteers): void {
  if (ctx.stopCancel() !== null && waiting.newestUnanswered) {
    ctx.deps.withdrawRequests()
    void ctx.deps.connection.cancel().catch(() => undefined)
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
