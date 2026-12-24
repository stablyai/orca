import type { AcpInFlightTurn } from './acp-structured-turn-settlement'
import type { AcpStructuredTurns } from './acp-structured-turns'

/** The newest prompt sent behind a yielded one, on an agent that takes overlapping prompts. Cancelling
 *  ends the running step, so every older one must already have yielded to it. One adopted after a
 *  restart carries no text to write again. */
function sendNowEntry(turns: AcpStructuredTurns): AcpInFlightTurn | null {
  const { active, steering } = turns.flight
  const entry = steering.at(-1)
  const ready =
    turns.deps.dialect?.promptSteers === true &&
    !turns.stopped &&
    [active, ...steering.slice(0, -1)].every((earlier) => earlier?.settled?.ok === true)
  return ready && entry?.sent && !entry.send.adopted && !entry.settled && !entry.resend
    ? entry
    : null
}

export function acpSendNowId(turns: AcpStructuredTurns): string | undefined {
  const held = turns.running && !turns.stopped ? turns.steers.awaitingTurnEnd : undefined
  return held ?? sendNowEntry(turns)?.send.clientMessageId
}

/** A prompt the agent already has is cancelled and written again, so it stays one turn to everything
 *  above. A message Orca still holds cancels the turn and goes as the next one. */
export function sendAcpMessageNow(turns: AcpStructuredTurns, clientMessageId: string): boolean {
  if (acpSendNowId(turns) === clientMessageId && turns.steers.awaitingTurnEnd === clientMessageId) {
    turns.steers.cancelTurnForNext()
    return true
  }
  const entry = sendNowEntry(turns)
  if (!entry || entry.send.clientMessageId !== clientMessageId) {
    return false
  }
  const since = turns.withdrawalEpoch
  entry.resend = () => turns.withdrawnSince(since) === null
  turns.deps.withdrawRequests()
  void turns.deps.connection.cancel().catch(() => {
    entry.resend = undefined
  })
  return true
}
