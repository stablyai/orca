import type { LaunchAgentInNewTabArgs } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab-args'
import { findWorkspaceWithoutOpening } from '@/lib/agent-session/launch/new-tab/background-agent-launch'
import { activateAndRevealWorktreeWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import { reportAgentWorkspaceActivation } from '@/lib/workspace/activation/worktree-activation-outcome'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

export function isActiveWorkspaceCopy(worktreeId: string, hostId?: ExecutionHostId): boolean {
  const state = useAppStore.getState()
  return (
    state.activeWorktreeId === worktreeId &&
    (getResolvedExecutionHostIdForWorktree(state, worktreeId) ?? undefined) === hostId
  )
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
