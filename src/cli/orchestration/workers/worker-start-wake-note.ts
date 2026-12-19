// A worker start's note on where it came from, for the later turn Orca starts when the command
// finishes after this one; that turn posts nothing by itself. The bot decides whether to post.
import { readInjectedAgentSessionId } from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { RuntimeClient } from '../../runtime/client'
import { orchestrationCliName } from '../agent-view'

// `laterTurn`: the host checked this chat's agent starts that turn; a host without it never did.
type WakeReplyPlace = { place: string | null; laterTurn?: boolean }

const WAKE_NOTE_TIMEOUT_MS = 5_000

/** Null outside a bot chat, from a host that predates it, for an agent not known to start that later
 *  turn, or when Orca can't prove the place. */
export async function readWorkerStartWakeNote(client: RuntimeClient): Promise<string | null> {
  const sessionId = readInjectedAgentSessionId()
  if (!sessionId) {
    return null
  }
  // Optional, so a host slow to answer never holds the start back for long.
  const answer = await client
    .call<WakeReplyPlace>(
      'connector.wakeReplyPlace',
      { sessionId },
      { timeoutMs: WAKE_NOTE_TIMEOUT_MS }
    )
    .catch(() => null)
  const found = answer?.result
  return found?.place && found.laterTurn === true ? formatWorkerStartWakeNote(found.place) : null
}

export function formatWorkerStartWakeNote(place: string, cli = orchestrationCliName()): string {
  return `[Orca: this start came from ${place}. If this command finishes after this turn, Quibo starts a later turn for it. That turn stays in Quibo; ${cli} bot reply --text '...' posts to ${place}.]`
}
