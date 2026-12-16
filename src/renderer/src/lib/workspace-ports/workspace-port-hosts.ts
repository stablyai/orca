import { buildExecutionHostRegistry } from '../../../../shared/execution-host/execution-host-registry'
import { isProjectsHiddenHost } from '../../../../shared/project/catalog/hidden-projects'
import { runtimeRpcTargetForAuthorityKey } from '@/runtime/rpc/targets/runtime-client-target'
import type { AppState } from '@/store/types'
import { getCachedHasAnyWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { getIndexedRepoExecutionHostLookup } from '@/lib/workspace/ownership/repo-owner-index'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { resolveWorktreeExecutionHost } from '../../../../shared/execution-host/worktree-execution-host-resolution'
import { getFolderWorkspaceHostId } from '../../../../shared/folder-workspaces/folder-workspace-host-id'

export function selectWorkspacePortHosts(
  state: Pick<AppState, 'repos' | 'worktreesByRepo' | 'folderWorkspaces' | 'projectGroups'>
): Set<ExecutionHostId | null> {
  const hosts = new Set<ExecutionHostId | null>()
  for (const folder of selectFolderWorkspaces(state)) {
    hosts.add(getFolderWorkspaceHostId(folder, state.projectGroups))
  }
  const worktrees = selectWorktreesByRepo(state)
  if (!getCachedHasAnyWorktrees(worktrees)) {
    return hosts
  }
  const lookup = getIndexedRepoExecutionHostLookup(state.repos)
  for (const rows of Object.values(worktrees)) {
    for (const row of rows) {
      const runtime = row.runtimeOwnerEnvironmentId?.trim()
      if (runtime) {
        hosts.add(toRuntimeExecutionHostId(runtime))
      } else if (row.hostId) {
        hosts.add(row.hostId)
      } else {
        const owner = resolveWorktreeExecutionHost(lookup, row)
        // An unresolved workspace still enables polling, but cannot signal local activity.
        hosts.add(owner.kind === 'resolved' ? owner.hostId : null)
      }
    }
  }
  return hosts
}

export function workspacePortScanTargets(
  registry: Pick<AppState, 'repos' | 'settings'>,
  workspaceHosts: ReadonlySet<ExecutionHostId | null>
) {
  const hosts = new Set(buildExecutionHostRegistry(registry).map((host) => host.id))
  // Folder-only runtimes can be absent from both the repo catalog and the focused host.
  for (const host of workspaceHosts) {
    if (host) {
      hosts.add(host)
    }
  }
  // Shared agents expose workspace rows but do not share workspacePorts.scan.
  return [...hosts]
    .filter((host) => !isProjectsHiddenHost(host))
    .map(runtimeRpcTargetForAuthorityKey)
    .filter((target) => target !== null)
}
