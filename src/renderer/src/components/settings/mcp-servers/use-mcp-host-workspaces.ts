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
import { useRuntimeHostStatusViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'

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

/** True only while this host's workspace list has not loaded yet (not when it genuinely has zero). */
export function useMcpHostWorkspacesLoading(target: RuntimeClientTarget): boolean {
  const hostId = getRuntimeTargetHostId(target)
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const workspaceSessionReady = useAppStore((state) => state.workspaceSessionReady)
  const reposFetchGeneration = useAppStore((state) => state.reposFetchGeneration)
  const hasFolderCatalog = useAppStore((state) =>
    Boolean(state.folderWorkspaceCatalogByHost[hostId])
  )
  const remoteChecking = useRuntimeHostStatusViewSelector(
    environmentId,
    (entry) => entry?.snapshot?.verification === 'checking'
  )
  if (environmentId === null) {
    return !workspaceSessionReady && reposFetchGeneration === 0
  }
  return remoteChecking && !hasFolderCatalog
}
