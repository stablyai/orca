import { revealTerminalPane } from '@/lib/workspace/activation/reveal-terminal-pane'
import { isExecutionHostForWorktree } from '@/lib/workspace/ownership/qualified-worktree-execution-owner'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { activateStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import {
  structuredAgentSessionOwnerForTab,
  structuredAgentSessionTargetForHost
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { useAppStore } from '@/store/index'
import type { DashboardRevealAgentArgs } from '../../../../../shared/agent-status/presentation/dashboard-snapshot'

export function revealDashboardAgent(args: DashboardRevealAgentArgs): boolean {
  const state = useAppStore.getState()
  const tab = state.unifiedTabsByWorktree[args.worktreeId]?.find(
    (candidate) =>
      candidate.id === args.tabId &&
      candidate.worktreeId === args.worktreeId &&
      candidate.contentType === 'agent-session'
  )
  if (tab) {
    const owner =
      tab.executionHostId ?? args.executionHostId ?? structuredAgentSessionOwnerForTab(state, tab)
    const target = structuredAgentSessionTargetForHost(owner)
    const executionHostId = args.executionHostId ?? owner
    if (
      !target ||
      !executionHostId ||
      !isExecutionHostForWorktree(state, args.worktreeId, executionHostId, owner)
    ) {
      return false
    }
    if (activateAndRevealWorkspace(args.worktreeId, { executionHostId }) === false) {
      return false
    }
    return activateStructuredAgentSessionTab({
      worktreeId: args.worktreeId,
      tabId: tab.id,
      target,
      flashPane: true
    })
  }
  return revealTerminalPane({
    worktreeId: args.worktreeId,
    tabId: args.tabId,
    leafId: args.leafId,
    executionHostId: args.executionHostId ?? null
  })
}
