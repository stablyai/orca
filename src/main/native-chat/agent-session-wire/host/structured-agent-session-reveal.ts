// Open a chat on demand without starting a child; failed journal opens retain a Retry tab.

import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { journalOpenRefusal } from '../../agent-session-journal/replay/journal-open-failure'
import type { ReadContext } from './structured-agent-session-conversation-reads'
import { refreshStructuredAgentSessionHistory } from './structured-agent-session-history-refresh'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionReveal
} from './structured-agent-session-host-types'

export function createHistoryRefreshingReveal(
  context: () => ReadContext,
  openForReveal: ReadContext['conversation']
) {
  const refreshes = new Map<string, Promise<void>>()
  return async (id: string) => {
    const { deps, sessions, runtimeState, trackRefresh, publishStatus } = context()
    const result = await revealStructuredAgentSession(deps, id, openForReveal)
    if (result.readable && !refreshes.has(id)) {
      const session = sessions.get(id)
      const wait = runtimeState.acquireAborts.begin(id)
      const operation = refreshStructuredAgentSessionHistory(
        deps,
        id,
        session,
        () => sessions.get(id) === session && !runtimeState.startFlights.has(id),
        wait.signal,
        () => publishStatus(id)
      ).finally(() => {
        wait.end()
        refreshes.delete(id)
      })
      refreshes.set(id, operation)
      trackRefresh(operation)
    }
    return result
  }
}

export async function revealStructuredAgentSession(
  deps: { store: Pick<StructuredAgentSessionHostDeps['store'], 'getConversation'> },
  sessionId: string,
  openConversation: (sessionId: string) => Promise<unknown>
): Promise<StructuredAgentSessionReveal> {
  const record = deps.store.getConversation(sessionId)
  if (!record) {
    throw agentSessionRefusalError('agent_session_identity_required', { reason: 'recordMissing' })
  }
  // Reveal grants no ownership, so contested/reconciling leases must remain inspectable.
  const openRefusal = await openConversation(sessionId).then(
    () => null,
    (error: unknown) => journalOpenRefusal(error)
  )
  return {
    sessionId,
    // Record-authoritative workspace prevents caller-directed tab publication.
    workspaceId: record.location.workspaceId,
    agent: record.provider,
    readable: openRefusal === null,
    ...(openRefusal ? { openRefusal } : {})
  }
}
