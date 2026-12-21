import { getRepoExecutionHostId } from '../../../../../src/shared/execution-host/execution-host'
import type {
  MobileWorkspaceRepo,
  NewWorktreeFolderLaunch
} from '../forms/new-worktree-modal-types'
import type { useNewWorkspaceCreateSubmit } from './use-new-workspace-create-submit'

type FolderCreate = NonNullable<Parameters<typeof useNewWorkspaceCreateSubmit>[0]['folderLaunch']>

/** The create-submit args of a composer opened from a folder screen. */
export function folderLaunchCreateArgs(folderLaunch: NewWorktreeFolderLaunch | undefined) {
  return folderLaunch
    ? {
        folderLaunch: {
          ...folderLaunch.submit,
          executionHostId: folderLaunch.executionHostId,
          parent: {
            parentWorkspace: folderLaunch.parentWorkspace,
            parentWorkspaceOrigin: 'manual' as const
          }
        }
      }
    : {}
}

/** Admitted for the repo actually picked, before anything is sent; the folder screen owns it until it settles. */
export function admitFolderCreate(folder: FolderCreate | undefined, repo: MobileWorkspaceRepo) {
  if (!folder) {
    return undefined
  }
  return getRepoExecutionHostId(repo) === folder.executionHostId ? folder.begin(repo) : null
}
