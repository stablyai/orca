import { useEffect, useState } from 'react'
import { appStoreActions } from '@/store/actions'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../../../shared/repository/repo-types'

/** Whether a Folder project can offer "Open as Git repository", and the action that tries it. */
export function useOpenFolderProjectAsGit(repo: Repo): {
  canOpenAsGit: boolean
  /** Resolves null on success, or the host's reason (possibly empty) on failure. */
  openAsGit: () => Promise<string | null>
} {
  const repoHostId = getRepoExecutionHostId(repo)
  const isLocalFolder =
    repoHostId === LOCAL_EXECUTION_HOST_ID && isFolderRepo(repo) && !repo.connectionId
  // Holds the local path that probed as a Git root, so a switch to another project never reuses it.
  const [localGitRootPath, setLocalGitRootPath] = useState<string | null>(null)
  useEffect(() => {
    if (!isLocalFolder) {
      return
    }
    let live = true
    void window.api.projects.probeMemberPath({ path: repo.path }).then(
      (probed) => {
        if (live) {
          setLocalGitRootPath(probed.kind === 'git' ? repo.path : null)
        }
      },
      () => {
        if (live) {
          setLocalGitRootPath(null)
        }
      }
    )
    return () => {
      live = false
    }
  }, [isLocalFolder, repo.path])
  // Why: paired hosts prove the switch and can't be probed here. A local Folder project that holds a .git is one the automatic upgrade skipped, and the refusal says why. SSH switches are not proven.
  // Linked folders keep one shared Folder project across hosts, so the automatic upgrade leaves them alone too.
  const canOpenAsGit =
    isFolderRepo(repo) &&
    !repo.linkedFolderProjectId &&
    !repo.connectionId &&
    (parseExecutionHostId(repoHostId)?.kind === 'runtime' ||
      (isLocalFolder && localGitRootPath === repo.path))
  const openAsGit = async (): Promise<string | null> => {
    let failure: unknown = null
    const opened = await appStoreActions.updateRepo(
      repo.id,
      { kind: 'git' },
      {
        hostId: repoHostId,
        onError: (error) => {
          failure = error
        }
      }
    )
    return opened ? null : extractIpcErrorMessage(failure, '')
  }
  return { canOpenAsGit, openAsGit }
}
