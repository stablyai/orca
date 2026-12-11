import type { StructuredAgentSessionStatusState } from './structured-agent-session-status-journal-projection'

/** A bot host's rules for a chat's settled turns: its preview skips quiet markers, and some endings
 *  are no news. */
export type StructuredAgentSessionTurnEndPolicy = {
  botSession: boolean
  quietEnd: (outcome: 'success' | 'failure', usageLimited?: boolean) => boolean
}

/** Whether its alert stays quiet: a turn that succeeded on a bot's quiet marker, or one that ended
 *  in a way its host keeps quiet (a look-around that already failed last time). */
export function withHostTurnEnd(
  state: StructuredAgentSessionStatusState,
  quietEnd?: (outcome: 'success' | 'failure', usageLimited?: boolean) => boolean,
  usageLimited = false
): StructuredAgentSessionStatusState {
  const outcome = state.summary.turnOutcome
  const request = state.latestRequest
  const quiet =
    outcome === 'failure'
      ? quietEnd?.('failure', usageLimited) === true
      : request?.kind === 'turn' &&
        request.outcome === 'success' &&
        (state.quietAnswer === true || quietEnd?.('success') === true)
  return quiet ? { ...state, quiet: true } : state
}
