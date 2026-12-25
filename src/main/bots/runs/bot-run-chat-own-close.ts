// A Home Chat whose own turn starts a new Home Chat (`orca bot new-chat`) closes under that turn,
// cutting it with no verdict: the runs watching the chat read that cut as the end the turn asked for.
import type { BotRunSend } from '../bot-run-turn-watch'

const runsWatching = new Map<string, Set<BotRunSend>>()
const closedOnTheirOwnTurn = new WeakSet<BotRunSend>()

/** Called before the close; returns the undo for a close that did not happen. */
export function markChatClosingOnItsOwnTurn(sessionId: string): () => void {
  const runs = [...(runsWatching.get(sessionId) ?? [])]
  runs.forEach((run) => closedOnTheirOwnTurn.add(run))
  return () => runs.forEach((run) => closedOnTheirOwnTurn.delete(run))
}

/** Watches the chat a run's send went to until `signal` ends the run's watch. */
export function watchChatClosingOnItsOwnTurn(send: BotRunSend, signal: AbortSignal): void {
  const watching = runsWatching.get(send.sessionId) ?? new Set()
  runsWatching.set(send.sessionId, watching.add(send))
  const stop = () => {
    if (watching.delete(send) && watching.size === 0) {
      runsWatching.delete(send.sessionId)
    }
  }
  signal.addEventListener('abort', stop, { once: true })
}

export const chatClosedOnItsOwnTurn = (send: BotRunSend): boolean => closedOnTheirOwnTurn.has(send)
