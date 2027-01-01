import { createCwdContainment, isOnCallerFilesystem } from './caller-cwd-containment'
import { getCallerExecutionHostId } from './caller-host-worktree-selection'
import { resolveQualifiedFolderWorkspaceResult } from '../../shared/folder-workspaces/folder-workspace-execution-host'
import { getFolderWorkspaceWorktree } from '#shared/folder-workspaces/folder-workspace-worktree'
import { isStandaloneTerminalWorktree } from '#shared/folder-workspaces/thread-home-worktree'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { CatalogRow } from './workspace-catalog-row'
import type { RuntimeClient } from '../runtime/client'

/**
 * Repo-backed rows plus the folder workspaces that enclose cwd, each with its derived host so the
 * caller-host rules apply to both kinds. A folder whose host can't be derived stays in, marked
 * unresolved, so selection refuses rather than silently skipping a possible owner.
 */
export async function readEnclosingWorkspaceCatalog(
  client: RuntimeClient,
  cwd: string
): Promise<CatalogRow[]> {
  const [worktrees, folders] = await Promise.all([
    client.call('worktree.list', { limit: 10_000 }),
    client.call('folderWorkspace.list')
  ])
  const rows: CatalogRow[] = worktrees.result.worktrees
  const allFolders = folders.result.folderWorkspaces
  if (allFolders.length === 0) {
    return rows
  }
  // Hosts come first: only a folder on the caller's own filesystem may be resolved locally.
  const [groups, repos] = await Promise.all([
    client.call('projectGroup.list'),
    client.call<Extract<RpcResultByMethod['repo.list'], { repos: unknown }>>('repo.list')
  ])
  const contains = createCwdContainment(cwd, getCallerExecutionHostId())
  const folderRows = allFolders.flatMap((folder): CatalogRow[] => {
    const host = resolveQualifiedFolderWorkspaceResult(
      {
        folderWorkspaces: [folder],
        projectGroups: groups.result.groups,
        repos: repos.result.repos
      },
      folder.id
    )
    const base = {
      id: folderWorkspaceKey(folder.id),
      path: folder.folderPath,
      ...(isStandaloneTerminalWorktree(getFolderWorkspaceWorktree(folder))
        ? { standaloneTerminal: true as const }
        : {})
    }
    const row: CatalogRow =
      host.kind === 'selected'
        ? { ...base, hostId: host.value.hostId }
        : { ...base, hostUnresolved: true }
    return contains(row.path, isOnCallerFilesystem(row)) === null ? [] : [row]
  })
  return [...rows, ...folderRows]
}
