import {
  isReopenedChatTabId,
  isStructuredAgentSessionHostTabId,
  structuredAgentSessionHostTabId
} from '../../../../shared/agent-session/view/structured-agent-session-host-tab-id'
import { structuredAgentSessionTabId } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { structuredAgentSessionIdFromTabId } from '../../../../shared/agent-session/view/structured-agent-session-tab-id'
import type { RuntimeMobileSessionTabGroup } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { Tab, TabGroup } from '../../../../shared/workspace-layout/tab-groups/tab-types'

const LIVE_CHAT_TAB_PREFIX = structuredAgentSessionHostTabId('')

function liveChatTabIdForSavedEntry(sessionId: string, savedTabId: string): string {
  return isReopenedChatTabId(savedTabId) ? savedTabId : structuredAgentSessionHostTabId(sessionId)
}

/** Map live snapshot chat tab IDs (`agent-session:<id>`) to saved Store tab row IDs (`structured-agent-session-<id>`). */
export function savedTabGroupsFromLive(
  worktreeId: string,
  groups: readonly RuntimeMobileSessionTabGroup[],
  entries: readonly Tab[] | undefined
): TabGroup[] {
  const savedIdByLiveId = new Map<string, string>()
  for (const entry of entries ?? []) {
    if (entry.contentType === 'agent-session') {
      savedIdByLiveId.set(liveChatTabIdForSavedEntry(entry.entityId, entry.id), entry.id)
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
    ...(group.recentTabIds ? { recentTabIds: group.recentTabIds.map(toSavedId) } : {})
  }))
}

/** Map saved Store chat tab row IDs to live snapshot chat tab IDs; legacy `agent-session:<id>` passes through. */
export function liveTabGroupsFromSaved(
  groups: readonly TabGroup[] | undefined,
  entries: readonly Tab[] | undefined
): RuntimeMobileSessionTabGroup[] | undefined {
  if (!groups) {
    return undefined
  }
  const liveIdBySavedId = new Map<string, string>()
  for (const entry of entries ?? []) {
    if (entry.contentType === 'agent-session') {
      liveIdBySavedId.set(entry.id, liveChatTabIdForSavedEntry(entry.entityId, entry.id))
    }
  }
  const toLiveId = (tabId: string): string => {
    const mapped = liveIdBySavedId.get(tabId)
    if (mapped) {
      return mapped
    }
    const sessionId = structuredAgentSessionIdFromTabId(tabId)
    return sessionId ? structuredAgentSessionHostTabId(sessionId) : tabId
  }
  return groups.map((group) => ({
    id: group.id,
    activeTabId: group.activeTabId ? toLiveId(group.activeTabId) : null,
    tabOrder: group.tabOrder.map(toLiveId),
    ...(group.recentTabIds ? { recentTabIds: group.recentTabIds.map(toLiveId) } : {})
  }))
}
