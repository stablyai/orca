// Send open with the chat’s slot ID, select only after main draws it, and use afterPendingTab before reading the returned tab from store.

import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { defaultAgentChatLabel } from '../../../../../../shared/agent-session/conversation-naming/agent-session-chat-label'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { useAppStore } from '@/store/index'
import { openContentTabThroughLayoutOwner } from '@/runtime/workspace-layout/intents/layout-owner-content-tab-open'
import {
  afterPendingGroupOpens,
  hasPendingEntityTab
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { contentTabOpenPlacement } from '@/store/slices/tabs/content-tab-open-placement'
import type { TabSplitTarget } from '@/store/slices/tabs/tabs-slice-contract'

export type AgentSessionTabOpen = {
  worktreeId: string
  executionHostId: ExecutionHostId
  sessionId: string
  /** The chat tab's id, as the launch records it. */
  tabId: string
  agent: string
  targetGroupId?: string
  split?: TabSplitTarget
  afterTabId?: string
  shouldActivate: () => boolean
  /** Today's draw, for a twin main may route to a paired server. */
  drawHere: () => Tab
}

/** What a caller may rely on before main's frame draws the tab: its id and the chat it shows. */
export type OpenedAgentSessionTab = Pick<Tab, 'id' | 'entityId'>

// Main treats a second split naming the same group as an open into that group.
const pendingAgentGroups = new Map<string, string>()

/** Null when main is not asked (a paired server owns the workspace's layout): draw as today. */
export function openAgentSessionTabThroughLayoutOwner(
  open: AgentSessionTabOpen
): OpenedAgentSessionTab | null {
  const { worktreeId, sessionId, tabId } = open
  const state = useAppStore.getState()
  const label = isTuiAgent(open.agent)
    ? defaultAgentChatLabel(open.agent)
    : getAgentLabel(open.agent)
  const placement = contentTabOpenPlacement(state, worktreeId, tabId, {
    targetGroupId: open.targetGroupId,
    split: open.split,
    afterTabId: open.afterTabId,
    executionHostId: open.executionHostId
  })
  if (!placement) {
    return null
  }
  const tab = { id: tabId, entityId: sessionId }
  // A second launch of the same chat waits for the first open.
  if (hasPendingEntityTab(worktreeId, sessionId)) {
    return tab
  }
  const source =
    open.split && JSON.stringify([open.executionHostId, worktreeId, open.split.sourceGroupId])
  const pendingGroup = source && pendingAgentGroups.get(source)
  if (pendingGroup) {
    placement.groupId = pendingGroup
  }
  const sent = openContentTabThroughLayoutOwner(state, {
    worktreeId,
    entityId: sessionId,
    command: { type: 'openAgentSessionTab', tabId, sessionId, agent: open.agent, ...placement },
    facts: { label },
    shown: (shownId) => {
      if (!open.shouldActivate()) {
        return
      }
      const current = useAppStore.getState()
      current.activateTab(shownId, { worktreeId })
      current.setActiveTabType('agent-session', worktreeId)
    },
    drawHere: () => open.drawHere().id
  })
  if (sent && source && !pendingGroup) {
    pendingAgentGroups.set(source, placement.groupId)
    afterPendingGroupOpens(placement.groupId, () => pendingAgentGroups.delete(source))
  }
  return sent ? tab : null
}
