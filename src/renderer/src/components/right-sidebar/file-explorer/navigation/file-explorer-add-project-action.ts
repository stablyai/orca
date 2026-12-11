import { isFolderRepo, isGitRepoKind } from '../../../../../../shared/repository/repo-kind'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { TreeNode } from '../tree/file-explorer-types'

export type AddProjectFromFolderModalData = {
  folderPath: string
  runtimeEnvironmentId: string | null
}

// Only paired servers can add projects on SSH hosts; direct ssh: folders cannot.
export function canShowAddAsProjectAction(node: TreeNode, activeRepo: Repo | null): boolean {
  if (!node.isDirectory || !activeRepo) {
    return false
  }
  const hostKind = parseExecutionHostId(getRepoExecutionHostId(activeRepo))?.kind
  if (isFolderRepo(activeRepo)) {
    return hostKind !== 'ssh'
  }
  // Meta-repos hold nested repos; the handler checks for a .git marker, which is a local stat.
  return isGitRepoKind(activeRepo) && hostKind === 'local'
}

export function buildAddProjectFromFolderModalData(
  node: TreeNode,
  activeRepo: Repo
): AddProjectFromFolderModalData {
  // Keep subfolders on their repo's owner host rather than the mutable global selection.
  const host = parseExecutionHostId(getRepoExecutionHostId(activeRepo))
  return {
    folderPath: node.path,
    runtimeEnvironmentId: host?.kind === 'runtime' ? host.environmentId : null
  }
}
