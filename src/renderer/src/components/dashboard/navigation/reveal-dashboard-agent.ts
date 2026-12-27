import { revealAgentPane } from '@/lib/workspace/activation/reveal-agent-pane'
import { selectActivityInboxEnabled } from '@/lib/activity-center-enabled'
import { useAppStore } from '@/store/index'
import type { DashboardRevealAgentArgs } from '../../../../../shared/agent-status/presentation/dashboard-snapshot'

export function revealDashboardAgent(args: DashboardRevealAgentArgs): boolean {
  return revealAgentPane(
    {
      worktreeId: args.worktreeId,
      tabId: args.tabId,
      leafId: args.leafId,
      executionHostId: args.executionHostId ?? null
    },
    // Why: like Cmd-J, leave only the Activity inbox, which cannot show the workspace; the legacy Agents list highlights it.
    { showWorkspaceList: selectActivityInboxEnabled(useAppStore.getState()) }
  )
}
