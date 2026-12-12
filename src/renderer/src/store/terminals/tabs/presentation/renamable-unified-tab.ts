import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { ownWorkspaceValues } from '@/lib/workspace/ownership/own-workspace-entries'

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

/** Single-pass index matching `findRenamableUnifiedTab` precedence (first terminal entityId, else first agent-session id). */
export function indexRenamableUnifiedTabs(
  unifiedTabsByWorktree: Record<string, Tab[]>
): Map<string, Tab> {
  const byId = new Map<string, Tab>()
  for (const tabs of ownWorkspaceValues(unifiedTabsByWorktree)) {
    for (const entry of tabs) {
      if (entry.contentType === 'terminal') {
        const existing = byId.get(entry.entityId)
        if (!existing || existing.contentType !== 'terminal') {
          byId.set(entry.entityId, entry)
        }
      } else if (entry.contentType === 'agent-session' && !byId.has(entry.id)) {
        byId.set(entry.id, entry)
      }
    }
  }
  return byId
}
