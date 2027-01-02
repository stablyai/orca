import { sessionHistoryPathKey } from '#shared/ai-vault/scanning/ai-vault-prior-worktree-paths'
import { buildFolderHostGroupIndex } from '#shared/folder-workspaces/folder-host-group-index'
import { resolveQualifiedFolderWorkspaceResult } from '#shared/folder-workspaces/folder-workspace-execution-host'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { CatalogGroups } from '#shared/folder-workspaces/folder-host-group-index'
import type {
  FolderHostCatalog,
  FolderHostRepo
} from '#shared/folder-workspaces/folder-workspace-execution-host'

/** A path can be re-registered by a different repo or folder after a link was saved. */
export function registeredSessionRoots(catalog: {
  executionHostId: ExecutionHostId
  repos: readonly { path: string }[]
  projectHostSetups: readonly { path: string }[]
  worktreeMeta: Readonly<Record<string, { taskFolderRoot?: string }>>
  readFolderHostState(): {
    folderWorkspaces: FolderHostCatalog['folderWorkspaces']
    projectGroups: CatalogGroups
    repos: readonly FolderHostRepo[]
  }
}): Set<string> {
  const roots = new Set<string>()
  for (const repo of catalog.repos) {
    roots.add(sessionHistoryPathKey(repo.path))
  }
  for (const setup of catalog.projectHostSetups) {
    roots.add(sessionHistoryPathKey(setup.path))
  }
  for (const [id, meta] of Object.entries(catalog.worktreeMeta)) {
    const path = splitWorktreeIdForFilesystem(id)?.worktreePath
    if (path) {
      roots.add(sessionHistoryPathKey(path))
    }
    if (meta.taskFolderRoot) {
      roots.add(sessionHistoryPathKey(meta.taskFolderRoot))
    }
  }

  const state = catalog.readFolderHostState()
  const index = buildFolderHostGroupIndex(state.projectGroups)
  for (const folder of state.folderWorkspaces) {
    const owner = resolveQualifiedFolderWorkspaceResult(
      { ...state, folderWorkspaces: [folder] },
      folder.id,
      catalog.executionHostId,
      index
    )
    if (owner.kind !== 'missing') {
      roots.add(sessionHistoryPathKey(folder.folderPath))
    }
  }
  return roots
}
