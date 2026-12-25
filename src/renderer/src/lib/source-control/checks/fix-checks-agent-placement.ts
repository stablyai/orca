import { notifyAgentLaunchFailure } from '@/lib/agent-session/launch/failure/agent-launch-failure'
import type { LaunchAgentInNewTabArgs } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab-args'
import {
  settleAgentTabLaunch,
  type AgentTabLaunchOutcome
} from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab-host-agents'
import { activateAndRevealWorktreeWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import {
  reportAgentWorkspaceActivation,
  type WorkspaceActivationOutcome
} from '@/lib/workspace/activation/worktree-activation-outcome'
import { mountCreatedWorktreeStartupTabsInBackground } from '@/lib/workspace/creation/worktree-creation-background-mount'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { isWorktreeRetiredByRemoval } from '../../../../../shared/worktree/removal/removal-visibility'

export function isActiveWorkspaceCopy(worktreeId: string, hostId?: ExecutionHostId): boolean {
  const state = useAppStore.getState()
  return (
    state.activeWorktreeId === worktreeId &&
    (getResolvedExecutionHostIdForWorktree(state, worktreeId) ?? undefined) === hostId
  )
}

function findWorkspaceWithoutOpening(
  worktreeId: string,
  hostId?: ExecutionHostId
): WorkspaceActivationOutcome {
  const worktree = useAppStore.getState().getKnownWorktreeById(worktreeId, hostId)
  return worktree && !isWorktreeRetiredByRemoval(worktree)
    ? { opened: { primaryTabId: null } }
    : { refused: { reason: 'workspace-missing', failureNotified: false } }
}

export function fixChecksAgentPlacement(args: {
  agent: TuiAgent
  worktreeId: string
  hostId?: ExecutionHostId
  inBackground: boolean
}): Pick<LaunchAgentInNewTabArgs, 'activate' | 'beforeSurfaceOpen'> {
  const { agent, worktreeId, hostId, inBackground } = args
  return {
    ...(inBackground ? { activate: false } : {}),
    beforeSurfaceOpen: () =>
      reportAgentWorkspaceActivation(
        inBackground
          ? findWorkspaceWithoutOpening(worktreeId, hostId)
          : // Why: the launcher owns the initial surface, so revealing must not seed a sibling shell.
            activateAndRevealWorktreeWithOutcome(worktreeId, {
              executionHostId: hostId,
              providesInitialSurface: true
            }),
        agent,
        translate(
          'auto.lib.fix.checks.agent.launch.03c1d61f83',
          'Unable to open the workspace attached to these checks.'
        )
      )
  }
}

/** A terminal in a workspace nobody looks at runs its command only once its pane is mounted. */
export async function startFixChecksAgentInBackground(
  result: AgentTabLaunchOutcome,
  worktreeId: string,
  agent: TuiAgent
): Promise<boolean> {
  const settled = await settleAgentTabLaunch(result)
  mountCreatedWorktreeStartupTabsInBackground(worktreeId)
  if (settled.kind === 'failed' && !settled.notified) {
    notifyAgentLaunchFailure(agent)
  }
  return settled.kind !== 'failed' && settled.kind !== 'cancelled'
}
