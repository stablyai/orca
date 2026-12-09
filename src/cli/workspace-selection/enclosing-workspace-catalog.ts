import { resolve as resolvePath } from 'node:path'
import { createCwdContainment, isOnCallerFilesystem } from './caller-cwd-containment'
import { getCallerExecutionHostId } from './caller-host-worktree-selection'
import { resolveQualifiedFolderWorkspaceResult } from '../../shared/folder-workspaces/folder-workspace-execution-host'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../shared/project/groups/project-group-types'
import type { Repo } from '../../shared/repository/repo-types'
import type { RuntimeWorktreeListResult } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { CatalogRow } from './workspace-catalog-row'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'

/** An older Orca without the folder catalog keeps its repo-backed rows; any other failure is real. */
async function readOptional<TResult>(read: Promise<TResult>): Promise<TResult | undefined> {
  try {
    return await read
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      return undefined
    }
    throw error
  }
}

/** Per-client in-flight & completed catalog cache so resolving two flags in one CLI call never
 *  re-fetches the entire workspace catalog twice. */
const catalogCacheByClient = new WeakMap<RuntimeClient, Map<string, Promise<CatalogRow[]>>>()

/**
 * Repo-backed rows plus the folder workspaces that enclose cwd, each with its derived host so the
 * caller-host rules apply to both kinds. A folder whose host can't be derived stays in, marked
 * unresolved, so selection refuses rather than silently skipping a possible owner.
 */
export function readEnclosingWorkspaceCatalog(
  client: RuntimeClient,
  cwd: string
): Promise<CatalogRow[]> {
  const key = resolvePath(cwd)
  let byCwd = catalogCacheByClient.get(client)
  if (!byCwd) {
    byCwd = new Map()
    catalogCacheByClient.set(client, byCwd)
  }
  const cached = byCwd.get(key)
  if (cached) {
    return cached
  }
  const pending = fetchEnclosingWorkspaceCatalog(client, cwd).catch((error) => {
    byCwd.delete(key)
    throw error
  })
  byCwd.set(key, pending)
  return pending
}

async function fetchEnclosingWorkspaceCatalog(
  client: RuntimeClient,
  cwd: string
): Promise<CatalogRow[]> {
  // Fetch all four catalog tables in one parallel wave instead of two sequential round-trips.
  const [worktrees, folders, groups, repos] = await Promise.all([
    client.call<RuntimeWorktreeListResult>('worktree.list', { limit: 10_000 }),
    readOptional(client.call<{ folderWorkspaces: FolderWorkspace[] }>('folderWorkspace.list')),
    readOptional(client.call<{ groups: ProjectGroup[] }>('projectGroup.list')),
    readOptional(client.call<{ repos: Repo[] }>('repo.list'))
  ])
  const rows: CatalogRow[] = worktrees.result.worktrees
  const allFolders = folders?.result.folderWorkspaces ?? []
  if (allFolders.length === 0) {
    return rows
  }
  // Hosts come first: only a folder on the caller's own filesystem may be resolved locally.
  const contains = createCwdContainment(cwd, getCallerExecutionHostId())
  const folderRows = allFolders.flatMap((folder): CatalogRow[] => {
    const host =
      groups && repos
        ? resolveQualifiedFolderWorkspaceResult(
            {
              folderWorkspaces: [folder],
              projectGroups: groups.result.groups,
              repos: repos.result.repos
            },
            folder.id
          )
        : null
    const base = { id: folderWorkspaceKey(folder.id), path: folder.folderPath }
    const row: CatalogRow =
      host?.kind === 'selected'
        ? { ...base, hostId: host.value.hostId }
        : { ...base, hostUnresolved: true }
    return contains(row.path, isOnCallerFilesystem(row)) === null ? [] : [row]
  })
  return [...rows, ...folderRows]
}
