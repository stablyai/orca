import { revealTerminalPane } from '@/lib/workspace/activation/reveal-terminal-pane'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { activateStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import {
  structuredAgentSessionOwnerForTab,
  structuredAgentSessionTargetForTab
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { findTabByIdOrChatAlias } from '#shared/agent-session/view/structured-agent-session-tab'
import { selectActivityInboxEnabled } from '@/lib/activity-center-enabled'
import { useAppStore } from '@/store/index'
import type { DashboardRevealAgentArgs } from '../../../../../shared/agent-status/presentation/dashboard-snapshot'

export function revealDashboardAgent(args: DashboardRevealAgentArgs): boolean {
  const state = useAppStore.getState()
  // Why: like Cmd-J, leave only the Activity inbox, which cannot show the workspace; the legacy Agents list highlights it.
  const showWorkspaceList = selectActivityInboxEnabled(state)
  // A chat card's tabId is the conversation address, not the id of the tab showing it.
  const tab = findTabByIdOrChatAlias(
    state.unifiedTabsByWorktree[args.worktreeId]?.filter(
      (candidate) =>
        candidate.worktreeId === args.worktreeId && candidate.contentType === 'agent-session'
    ),
    args.tabId
  )
  if (tab) {
    const owner = structuredAgentSessionOwnerForTab(state, tab)
    const target = structuredAgentSessionTargetForTab(state, tab)
    if (!target) {
      return false
    }
    if (
      activateAndRevealWorkspace(args.worktreeId, {
        ...(owner ? { executionHostId: owner } : {}),
        showWorkspaceList
      }) === false
    ) {
      return false
    }
    return activateStructuredAgentSessionTab({
      worktreeId: args.worktreeId,
      tabId: tab.id,
      target,
      flashPane: true
    })
  }
  return revealTerminalPane(
    {
      worktreeId: args.worktreeId,
      tabId: args.tabId,
      leafId: args.leafId,
      executionHostId: args.executionHostId ?? null
    },
    { showWorkspaceList }
  )
}
