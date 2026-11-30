import { useAppStore } from '@/store'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { planAgentSessionLaunch } from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import { notifyAgentLaunchFailure } from '@/lib/agent-session/launch/failure/agent-launch-failure'
import { beginStructuredAgentSessionProvisionalLaunch } from '@/lib/agent-session/structured-agent-session-provisional-tab'
import { activateStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { addChatTabPane } from '@/lib/workspace/tabs/chat-tab-layout-state'
import type { ChatPaneDirection } from '@/lib/workspace/tabs/chat-tab-layout'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { isTuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent-config'
import { workspaceKindForWorktreeId } from '../../../../../../shared/agent-launch/contracts/workspace-launch-kind'
import { isStructuredTab } from '../../../../../../shared/agent-session/view/structured-agent-session-tab'

export function splitChatWithinTab(
  worktreeId: string,
  groupId: string,
  tabId: string,
  direction: ChatPaneDirection
): void {
  const state = useAppStore.getState()
  const tab = state.unifiedTabsByWorktree[worktreeId]?.find((row) => row.id === tabId)
  if (
    !tab ||
    tab.groupId !== groupId ||
    !isStructuredTab(tab) ||
    !isTuiAgent(tab.agentSessionAgent)
  ) {
    return
  }
  const agent = tab.agentSessionAgent
  const executionHostId = structuredAgentSessionOwnerForTab(state, tab)
  if (!executionHostId) {
    notifyAgentLaunchFailure(agent)
    return
  }
  const plan = planAgentSessionLaunch(state, {
    requestId: createBrowserUuid(),
    agent,
    requestedSurface: 'chat',
    selectedExecutionHostId: executionHostId,
    workspace: { kind: workspaceKindForWorktreeId(worktreeId), worktreeId }
  })
  if (plan.route !== 'structured-native-chat') {
    notifyAgentLaunchFailure(agent)
    return
  }

  const launch = beginStructuredAgentSessionProvisionalLaunch({
    plan,
    hooks: {},
    target: { worktreeId, executionHostId },
    targetGroupId: groupId,
    afterTabId: tabId,
    activate: false,
    onHostDeclined: () => ({ opened: false }),
    onTabOpenSettled: (addedId) => {
      const latest = useAppStore.getState()
      const tabs = latest.unifiedTabsByWorktree[worktreeId] ?? []
      const source = tabs.find((row) => row.id === tabId && row.groupId === groupId)
      const added = tabs.find((row) => row.id === addedId && row.groupId === groupId)
      if (!source || !added || !isStructuredTab(added)) {
        return
      }
      if (addChatTabPane(worktreeId, tabs, source, added, direction, latest)) {
        latest.recordFeatureInteraction('tab-splits')
        if (
          latest.activeWorktreeId === worktreeId &&
          latest.activeGroupIdByWorktree[worktreeId] === groupId &&
          latest.groupsByWorktree[worktreeId]?.find((group) => group.id === groupId)
            ?.activeTabId === tabId
        ) {
          activateStructuredAgentSessionTab({ worktreeId, tabId: added.id })
        }
      }
    }
  })
  if (!launch) {
    notifyAgentLaunchFailure(agent)
  }
}
