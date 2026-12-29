import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { AgentDetectionTarget } from '@/lib/agent-session/launch/inventory/useDetectedAgents'
import type { AgentMenuRowsTarget } from '@/lib/agent-session/launch/new-tab/new-tab-agent-menu-model'
import type { ComposerGroups } from '../composer-groups'

export type ComposerAgentRows = {
  target: AgentMenuRowsTarget
  detectionTarget: AgentDetectionTarget | undefined
}

/** Resolve the same launch workspace as submit; unknown pre-create hosts such as ephemeral VMs keep the unfiltered agent list. */
export function resolveComposerAgentRows(
  groups: Pick<ComposerGroups, 'initialTargetState' | 'runtimeTargetSelection'>
): ComposerAgentRows | null {
  const { selectedProjectGroup } = groups.initialTargetState
  const {
    isProjectGroupTarget,
    folderTargetRuntimeEnvironmentId,
    folderTargetAgentDetectionTarget,
    repoId,
    ephemeralVmsEnabled,
    selectedEphemeralVmRecipeId,
    newContainerSelected,
    selectedRepoRuntimeEnvironmentId,
    selectedRepoConnectionId,
    selectedWorkspaceTarget,
    selectedRepoIsGit,
    selectedRepoExecutionHostId
  } = groups.runtimeTargetSelection

  if (isProjectGroupTarget) {
    return selectedProjectGroup
      ? {
          target: {
            workspace: {
              kind: 'folder',
              runtimeEnvironmentId: folderTargetRuntimeEnvironmentId,
              executionHostId: getRepoExecutionHostId(selectedProjectGroup)
            }
          },
          detectionTarget: folderTargetAgentDetectionTarget
        }
      : null
  }
  if (!repoId || newContainerSelected || (ephemeralVmsEnabled && selectedEphemeralVmRecipeId)) {
    return null
  }
  const runtimeEnvironmentId = selectedRepoRuntimeEnvironmentId?.trim() || null
  const runTarget =
    selectedWorkspaceTarget.status === 'ready' ? selectedWorkspaceTarget.target : null
  return {
    target: {
      workspace: {
        kind: selectedRepoIsGit ? 'git-worktree' : 'folder',
        repoId,
        executionHostId: runTarget?.hostId ?? selectedRepoExecutionHostId ?? undefined
      }
    },
    detectionTarget: runtimeEnvironmentId
      ? { kind: 'runtime', environmentId: runtimeEnvironmentId }
      : typeof selectedRepoConnectionId === 'string'
        ? { kind: 'ssh', connectionId: selectedRepoConnectionId }
        : { kind: 'local' }
  }
}
