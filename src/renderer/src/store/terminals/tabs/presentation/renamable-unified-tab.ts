import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { ownWorkspaceValues } from '@/lib/workspace/ownership/own-workspace-entries'

function findUnifiedTabForPresentation(
  unifiedTabsByWorktree: Record<string, Tab[]>,
  tabId: string,
  includeRoom: boolean
): Tab | undefined {
  let fallback: Tab | undefined
  for (const tabs of Object.values(unifiedTabsByWorktree)) {
    for (const entry of tabs) {
      if (entry.contentType === 'terminal' && entry.entityId === tabId) {
        return entry
      }
      if (
        !fallback &&
        entry.id === tabId &&
        (entry.contentType === 'agent-session' || (includeRoom && entry.contentType === 'room'))
      ) {
        fallback = entry
      }
    }
  }
  return fallback
}

/** Presentation actions use terminal entityId for backed tabs, unified ID for rowless structured chats. */
export function findRenamableUnifiedTab(
  unifiedTabsByWorktree: Record<string, Tab[]>,
  tabId: string
): Tab | undefined {
  return findUnifiedTabForPresentation(unifiedTabsByWorktree, tabId, false)
}

/** Color actions also accept bot-group room tabs by unified ID; room names stay host-owned. */
export function findColorableUnifiedTab(
  unifiedTabsByWorktree: Record<string, Tab[]>,
  tabId: string
): Tab | undefined {
  return findUnifiedTabForPresentation(unifiedTabsByWorktree, tabId, true)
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
