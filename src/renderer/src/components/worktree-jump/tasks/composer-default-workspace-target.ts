import type { useAppStore } from '@/store/index'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { getNewWorkspaceDialogEligibleRepos } from '#shared/new-workspace/new-workspace-dialog-repo'
import { normalizeDefaultWorktreeHostId } from '#shared/execution-host/default-worktree-host'
import {
  buildComposerHosts,
  resolveComposerHostScope
} from '@/lib/workspace/creation/new-workspace-composer-hosts'
import { indexExecutionHostsById } from '#shared/execution-host/managed-orcad-execution-host'
import { executionHostRouteId } from '#shared/remote-runtime/relay/relayed-wsl-direct-copies'
import { resolveComposerActiveRepoId } from '@/lib/workspace/creation/new-workspace-composer-repo'
import { resolveWorkspaceCreationTarget } from '@/lib/workspace/creation/project-host-workspace-target'

/** The target New workspace would default to, used to scope task-link lookups to the same checkout. */
export function getComposerDefaultWorkspaceTarget(state: ReturnType<typeof useAppStore.getState>) {
  const eligibleRepos = getNewWorkspaceDialogEligibleRepos(state.repos)
  const activeRepoId = resolveComposerActiveRepoId(
    state.repos,
    eligibleRepos,
    state.activeRepoId,
    state.runtimeEnvironments
  )
  const hostOptions = buildComposerHosts(state, readRuntimeStatuses())
  const actionableHostIds = new Set(hostOptions.map((host) => host.id))
  const rawDefaultHostId = normalizeDefaultWorktreeHostId(state.settings?.defaultWorktreeHostId)
  const preferredHostId = rawDefaultHostId
    ? executionHostRouteId(indexExecutionHostsById(hostOptions), rawDefaultHostId)
    : null
  const resolution = resolveWorkspaceCreationTarget({
    eligibleRepos,
    projects: state.projects,
    projectHostSetups: state.projectHostSetups,
    activeRepoId,
    preferredHostId,
    activeHostId: state.activeWorkspaceExecutionHostId,
    focusedHostScope: resolveComposerHostScope(state, () => hostOptions),
    actionableHostIds
  })
  return resolution.status === 'ready' ? resolution.target : null
}
