import {
  agentSessionRowId,
  isStructuredAgentSessionHostTabId,
  structuredAgentSessionHostTabId
} from '../../../../shared/agent-session/view/structured-agent-session-host-tab-id'
import {
  CHAT_PANE_ADDRESS_PREFIX,
  structuredAgentSessionTabId
} from '../../../../shared/agent-session/view/chat-pane-address'
import type { RuntimeMobileSessionTabGroup } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { Tab, TabGroup } from '../../../../shared/workspace-layout/tab-groups/tab-types'

const LIVE_CHAT_TAB_PREFIX = structuredAgentSessionHostTabId('')

/** Map live snapshot chat tab IDs (`agent-session:<id>`) to saved Store tab row IDs (`structured-agent-session-<id>`).
 *  Live groups carry no tab folders, so each keeps its stored folders; the Loader drops members that left it. */
export function savedTabGroupsFromLive(
  worktreeId: string,
  groups: readonly RuntimeMobileSessionTabGroup[],
  entries: readonly Tab[] | undefined,
  stored: readonly TabGroup[] | undefined
): TabGroup[] {
  const storedFolders = new Map(
    (stored ?? []).flatMap((group) => (group.folders ? [[group.id, group.folders] as const] : []))
  )
  const savedIdByLiveId = new Map<string, string>()
  for (const entry of entries ?? []) {
    if (entry.contentType === 'agent-session') {
      savedIdByLiveId.set(agentSessionRowId(entry.entityId, entry.id), entry.id)
    }
  }
  const toSavedId = (tabId: string): string => {
    const mapped = savedIdByLiveId.get(tabId)
    if (mapped) {
      return mapped
    }
    return isStructuredAgentSessionHostTabId(tabId)
      ? structuredAgentSessionTabId(tabId.slice(LIVE_CHAT_TAB_PREFIX.length))
      : tabId
  }
  return groups.map((group) => ({
    id: group.id,
    worktreeId,
    activeTabId: group.activeTabId ? toSavedId(group.activeTabId) : null,
    tabOrder: group.tabOrder.map(toSavedId),
    ...(group.recentTabIds ? { recentTabIds: group.recentTabIds.map(toSavedId) } : {}),
    ...(storedFolders.has(group.id) ? { folders: storedFolders.get(group.id) } : {})
  }))
}

/** Inverse of `savedTabGroupsFromLive`: map persisted chat tab IDs back to live snapshot IDs so hydration keeps their slot. */
export function liveTabGroupsFromSaved(
  groups: readonly RuntimeMobileSessionTabGroup[] | undefined,
  entries: readonly Tab[] | undefined
): RuntimeMobileSessionTabGroup[] | undefined {
  if (!groups) {
    return undefined
  }
  const liveIdBySavedId = new Map<string, string>()
  for (const entry of entries ?? []) {
    if (entry.contentType === 'agent-session') {
      liveIdBySavedId.set(entry.id, agentSessionRowId(entry.entityId, entry.id))
    }
  }
  const toLiveId = (tabId: string): string => {
    const mapped = liveIdBySavedId.get(tabId)
    if (mapped) {
      return mapped
    }
    return tabId.startsWith(CHAT_PANE_ADDRESS_PREFIX)
      ? structuredAgentSessionHostTabId(tabId.slice(CHAT_PANE_ADDRESS_PREFIX.length))
      : tabId
  }
  return groups.map((group) => ({
    ...group,
    activeTabId: group.activeTabId ? toLiveId(group.activeTabId) : null,
    tabOrder: group.tabOrder.map(toLiveId),
    ...(group.recentTabIds ? { recentTabIds: group.recentTabIds.map(toLiveId) } : {})
  }))
}
