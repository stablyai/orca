import {
  hasAgentSessionConversation,
  type AgentSessionStoreState
} from './agent-session-store-state'

/** TEMPORARY, with `backfillBackgroundSessions`: holds the named tabless chats once. */
export function backfillAgentSessionBackground(
  state: AgentSessionStoreState,
  sessionIds: readonly string[]
): string[] {
  const tabs = state.sessionTabs
  if (!tabs || tabs.backgroundBackfilled) {
    return []
  }
  const added = sessionIds.filter(
    (id) => tabs.tabIdFor(id) === undefined && hasAgentSessionConversation(state, id)
  )
  for (const sessionId of added) {
    tabs.holdInBackground(sessionId)
  }
  tabs.backgroundBackfilled = true
  return added
}
