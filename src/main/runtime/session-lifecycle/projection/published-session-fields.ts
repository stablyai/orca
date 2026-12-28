import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'

/** The conversation a published status names, with what runs it. */
export function publishedSessionFields(
  source:
    | (Pick<AgentStatusEntry, 'executionHost' | 'orcaSessionId'> & {
        providerSession?: AgentStatusEntry['providerSession'] | null
      })
    | null
    | undefined
): Pick<AgentStatusEntry, 'providerSession' | 'executionHost' | 'orcaSessionId'> {
  return source?.providerSession
    ? {
        providerSession: source.providerSession,
        ...(source.executionHost ? { executionHost: source.executionHost } : {}),
        ...(source.orcaSessionId !== undefined ? { orcaSessionId: source.orcaSessionId } : {})
      }
    : {}
}
