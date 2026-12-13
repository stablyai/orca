import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'

/** Presentation actions use terminal entityId for backed tabs, unified ID for rowless structured chats. */
export function findRenamableUnifiedTab(
  unifiedTabsByWorktree: Record<string, Tab[]>,
  tabId: string
): Tab | undefined {
  let agentSession: Tab | undefined
  for (const tabs of Object.values(unifiedTabsByWorktree)) {
    for (const entry of tabs) {
      if (entry.contentType === 'terminal' && entry.entityId === tabId) {
        return entry
      }
      if (!agentSession && entry.contentType === 'agent-session' && entry.id === tabId) {
        agentSession = entry
      }
    }
  }
  return agentSession
}
