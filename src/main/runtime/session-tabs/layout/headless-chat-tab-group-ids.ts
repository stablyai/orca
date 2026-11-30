import {
  agentSessionRowId,
  isStructuredAgentSessionHostTabId,
  structuredAgentSessionHostTabId
} from '../../../../shared/agent-session/view/structured-agent-session-host-tab-id'
import { structuredAgentSessionTabId } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import type { RuntimeMobileSessionTabGroup } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { Tab, TabGroup } from '../../../../shared/workspace-layout/tab-groups/tab-types'

const LIVE_CHAT_TAB_PREFIX = structuredAgentSessionHostTabId('')

/** Map live snapshot chat tab IDs (`agent-session:<id>`) to saved Store tab row IDs (`structured-agent-session-<id>`). */
export function savedTabGroupsFromLive(
  worktreeId: string,
  groups: readonly RuntimeMobileSessionTabGroup[],
  entries: readonly Tab[] | undefined
): TabGroup[] {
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
    ...(group.recentTabIds ? { recentTabIds: group.recentTabIds.map(toSavedId) } : {})
  }))
}
