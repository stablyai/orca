import {
  settleAgentTabLaunch,
  type AgentTabLaunchOutcome
} from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab-host-agents'
import type { WorkspaceActivationOutcome } from '@/lib/workspace/activation/worktree-activation-outcome'
import { mountCreatedWorktreeStartupTabsInBackground } from '@/lib/workspace/creation/worktree-creation-background-mount'
import { useAppStore } from '@/store/index'
import { hasWorktreeTeardownStarted } from '@/store/slices/worktrees/teardown/worktree-delete-state-types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { isWorktreeRetiredByRemoval } from '../../../../../../shared/worktree/removal/removal-visibility'

/** What opening the workspace would answer, for a launch that leaves the view alone. */
export function findWorkspaceWithoutOpening(
  worktreeId: string,
  hostId?: ExecutionHostId
): WorkspaceActivationOutcome {
  const state = useAppStore.getState()
  const worktree = state.getKnownWorktreeById(worktreeId, hostId)
  return worktree &&
    !isWorktreeRetiredByRemoval(worktree) &&
    !hasWorktreeTeardownStarted(state.deleteStateByWorktreeId, worktreeId, hostId)
    ? { opened: { primaryTabId: null } }
    : { refused: { reason: 'workspace-missing', failureNotified: false } }
}

/** A terminal in a workspace nobody looks at runs its command only once its pane is mounted. */
export async function startAgentLaunchInBackground(
  result: AgentTabLaunchOutcome,
  worktreeId: string
): Promise<boolean> {
  const settled = await settleAgentTabLaunch(result)
  mountCreatedWorktreeStartupTabsInBackground(worktreeId)
  return settled.kind !== 'failed' && settled.kind !== 'cancelled'
}
