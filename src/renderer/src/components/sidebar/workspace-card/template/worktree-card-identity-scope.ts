import type { AppState } from '@/store/types'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'

export type WorktreeCardIdentityScope = 'branch' | 'folder' | 'both'

/** Whether the sidebar currently holds only git repos, only standalone folders, or a mix / project groups. */
export function selectWorktreeCardIdentityScope(
  state: Pick<AppState, 'projectGroups' | 'repos' | 'folderWorkspaces'>
): WorktreeCardIdentityScope {
  const hasProjectGroups = state.projectGroups.length > 0
  let hasGitRepo = false
  let hasFolderRepo = false
  for (const repo of state.repos) {
    if (isFolderRepo(repo)) {
      hasFolderRepo = true
    } else {
      hasGitRepo = true
    }
  }
  const hasFolder = hasFolderRepo || selectFolderWorkspaces(state).length > 0
  if (hasProjectGroups || (hasFolder && hasGitRepo)) {
    return 'both'
  }
  if (hasFolder) {
    return 'folder'
  }
  return 'branch'
}
