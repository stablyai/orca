// The workspaces a server's checklist names on a host: its repos by repo id, its folder workspaces as
// `folder:<id>`. Never a worktree, so a choice holds for every worktree of a repo.
import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../../shared/repository/repo-kind'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { isHostCatalogIdentityCurrent } from '@/store/host-catalog/host-catalog-fence'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { useRuntimeHostStatusViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'

export type McpHostWorkspace = { key: string; name: string; kind: 'repo' | 'folder' }

export function useMcpHostWorkspaces(target: RuntimeClientTarget): McpHostWorkspace[] {
  const hostId = getRuntimeTargetHostId(target)
  const repos = useAppStore((state) => state.repos)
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

/** True until both the host's live repo and folder catalogs have loaded for its current identity. */
export function useMcpHostWorkspacesLoading(target: RuntimeClientTarget): boolean {
  const hostId = getRuntimeTargetHostId(target)
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const repoCatalog = useAppStore((state) => state.repoCatalogByHost[hostId])
  const folderCatalog = useAppStore((state) => state.folderWorkspaceCatalogByHost[hostId])
  const removedRuntimeEnvironmentIds = useAppStore((state) => state.removedRuntimeEnvironmentIds)
  const pairingRevision = useAppStore((state) =>
    environmentId
      ? state.runtimeEnvironments.find((entry) => entry.id === environmentId)?.pairingRevision
      : undefined
  )
  const sshState = useAppStore((state) =>
    environmentId ? state.sshStateByEnvironment.get(environmentId) : undefined
  )
  const connectionKey = useRuntimeHostStatusViewSelector(environmentId, (entry) =>
    environmentId
      ? `${getRuntimeEnvironmentConnectionGeneration(environmentId)}:${entry?.hostContactEpoch ?? 0}`
      : ''
  )
  const identityState = { removedRuntimeEnvironmentIds }
  // Tie remote-identity subscriptions into this check so React Compiler re-evaluates module-fenced generations.
  const remoteIdentityObserved =
    pairingRevision !== null && sshState !== null && typeof connectionKey === 'string'
  return !(
    remoteIdentityObserved &&
    repoCatalog &&
    folderCatalog &&
    isHostCatalogIdentityCurrent(identityState, repoCatalog) &&
    isHostCatalogIdentityCurrent(identityState, folderCatalog)
  )
}
