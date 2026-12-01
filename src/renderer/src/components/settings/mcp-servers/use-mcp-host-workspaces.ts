// The workspaces a server's checklist names on a host: its repos by repo id, its folder workspaces as
// `folder:<id>`. Never a worktree, so a choice holds for every worktree of a repo.
import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { useUserManagedRepos } from '@/store/repos/user-managed-repos'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../../shared/repository/repo-kind'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { isHostIdentityContinued } from '@/runtime/rpc/environment-revisions/host-identity-fence'
import { isRemovedRuntimeHostId } from '@/store/host-catalog/removed-runtime-host-rows'

export type McpHostWorkspace = { key: string; name: string; kind: 'repo' | 'folder' }

export function useMcpHostWorkspaces(target: RuntimeClientTarget): McpHostWorkspace[] {
  const hostId = getRuntimeTargetHostId(target)
  const repos = useUserManagedRepos()
  const folders = useAppStore(selectFolderWorkspaces)
  return useMemo(
    () => [
      ...repos
        // Nested SSH repos drop host MCP servers at launch, so omit them from host switches.
        .filter((repo) => !repo.connectionId && getRepoExecutionHostId(repo) === hostId)
        .map((repo): McpHostWorkspace => ({
          key: repo.id,
          name: repo.displayName,
          kind: isFolderRepo(repo) ? 'folder' : 'repo'
        })),
      ...folders
        .filter((folder) => !folder.isArchived && getRepoExecutionHostId(folder) === hostId)
        .map((folder): McpHostWorkspace => ({
          key: folderWorkspaceKey(folder.id),
          name: folder.name,
          kind: 'folder'
        }))
    ],
    [repos, folders, hostId]
  )
}

/** True until this machine's repo and folder lists have both answered; empty lists count as answered. */
export function useMcpHostWorkspacesLoading(target: RuntimeClientTarget): boolean {
  const hostId = getRuntimeTargetHostId(target)
  // Why not the current connection: rows outlive a reconnect, and a refetch that fails after one would lock the toggle for good.
  return useAppStore((state) => {
    const repoCatalog = state.repoCatalogByHost[hostId]
    const folderCatalog = state.folderWorkspaceCatalogByHost[hostId]
    return !(
      repoCatalog &&
      folderCatalog &&
      !isRemovedRuntimeHostId(hostId, state.removedRuntimeEnvironmentIds) &&
      isHostIdentityContinued(repoCatalog.identity) &&
      isHostIdentityContinued(folderCatalog.identity)
    )
  })
}
