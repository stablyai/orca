import type { AppState } from '../../../types'
import { structuredTabsShowingConversation } from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { isStructuredTab } from '../../../../../../shared/agent-session/view/structured-agent-session-tab'
import type { AgentStatusStoreDraftTable } from '../../../../../../shared/agent-status/store/agent-status-store-table'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { readTabMapChanges } from '../../../record-transitions/keyed-record-change-reads'
import { collectOwnKeys } from './agent-status-projection-key-diff'

type ChatTabTopologyDraft = {
  /** The one tab standing for each conversation, by chat pane key. */
  represented: AgentStatusStoreDraftTable<Tab>
  nextTabOwners: Map<string, string | null>
  changedTabs: Set<string>
  changedKeys: Set<string>
}

/** Stages the chat tabs of every workspace bucket that changed since the last projection. */
export function stageChatTabTopology(
  tabsByWorktree: AppState['unifiedTabsByWorktree'],
  previousTabsByWorktree: AppState['unifiedTabsByWorktree'] | undefined,
  { represented, nextTabOwners, changedTabs, changedKeys }: ChatTabTopologyDraft
): void {
  const diff = previousTabsByWorktree
    ? readTabMapChanges(tabsByWorktree, previousTabsByWorktree)
    : null
  const addressed = diff?.kind === 'addressed' ? diff : undefined
  const owners = [
    ...(addressed?.workspaceIds ?? collectOwnKeys(previousTabsByWorktree, tabsByWorktree))
  ].filter((owner) => previousTabsByWorktree?.[owner] !== tabsByWorktree[owner])
  const changedChatTabs = (tabs: readonly Tab[] | undefined): readonly Tab[] =>
    tabs?.filter(
      (tab) => tab.contentType === 'agent-session' && (!addressed || addressed.tabIds.has(tab.id))
    ) ?? []

  const unrepresentedKeys = new Set<string>()
  for (const owner of owners) {
    for (const tab of changedChatTabs(previousTabsByWorktree?.[owner])) {
      const key = chatPaneKey(tab.entityId)
      changedTabs.add(tab.id)
      changedKeys.add(key)
      nextTabOwners.set(tab.id, null)
      if (represented.get(key)?.id === tab.id) {
        represented.delete(key)
        unrepresentedKeys.add(key)
      }
    }
  }
  // Insert after every removal: a chat moved between workspaces keeps its one conversation key.
  for (const owner of owners) {
    for (const tab of changedChatTabs(tabsByWorktree[owner])) {
      const key = chatPaneKey(tab.entityId)
      changedTabs.add(tab.id)
      changedKeys.add(key)
      nextTabOwners.set(tab.id, owner)
      // The first tab listed for a conversation represents it, as the status bridge's member does.
      if (isStructuredTab(tab) && !represented.has(key) && !unrepresentedKeys.has(key)) {
        represented.set(key, tab)
      }
    }
  }
  // Resolve every conversation whose representative was removed or updated using workspace/tab order.
  for (const key of unrepresentedKeys) {
    const [survivor] = structuredTabsShowingConversation(tabsByWorktree, key)
    if (survivor) {
      represented.set(key, survivor)
    }
  }
}
