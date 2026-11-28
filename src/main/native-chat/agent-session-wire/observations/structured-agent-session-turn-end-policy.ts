// A bot host's say over a chat's settled turns: which endings are no news to its owner.
import type { JournalObserverResult } from '../../agent-session-journal/journal-observer-read'

/** A bot host's rules for a chat's settled turns: its preview skips quiet markers, and some endings
 *  are no news. */
export type StructuredAgentSessionTurnEndPolicy = {
  botSession: boolean
  quietEnd: (
    outcome: 'success' | 'failure',
    usageLimited?: boolean,
    openerMail?: readonly string[]
  ) => boolean
}

/** Whether its alert stays quiet: a turn that succeeded on a bot's quiet marker, or one that ended
 *  in a way its host keeps quiet (a look-around that already failed last time). */
export function withHostTurnEnd(
  state: JournalObserverResult['state'],
  quietEnd?: StructuredAgentSessionTurnEndPolicy['quietEnd'],
  usageLimited = false
): JournalObserverResult['state'] {
  const outcome = state.summary.turnOutcome
  const request = state.latestRequest
  const quiet =
    outcome === 'failure'
      ? quietEnd?.('failure', usageLimited, state.openerMail) === true
      : request?.kind === 'turn' &&
        request.outcome === 'success' &&
        (state.quietAnswer === true || quietEnd?.('success', undefined, state.openerMail) === true)
  return quiet ? { ...state, quiet: true } : state
}
