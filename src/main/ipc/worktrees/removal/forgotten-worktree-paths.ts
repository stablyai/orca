import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  mergeExternalWorktreeInboxPaths,
  subtractExternalWorktreeInboxPaths
} from '../../../../shared/worktree/visibility/external-worktree-inbox'
import type { Store } from '../../../persistence/loading-store/store'

type ForgottenPathStore = Pick<Store, 'getRepos' | 'updateRepo'>

/** A checkout and a Task Folder's git member checkouts, each under its own local git repo. */
function localGitCheckoutPathsByRepo(
  store: ForgottenPathStore,
  repo: Repo,
  worktreePath: string,
  members: readonly TaskFolderMemberCheckout[] | undefined
): Map<Repo, string[]> {
  const hostId = getRepoExecutionHostId(repo)
  // The saved rows, not the caller's snapshot, so a concurrent forget or import is not overwritten.
  const repos = store.getRepos()
  const savedRepo = (repoId: string | undefined) =>
    repos.find(
      (candidate) => candidate.id === repoId && getRepoExecutionHostId(candidate) === hostId
    )
  const pathsByRepo = new Map<Repo, string[]>()
  const add = (target: Repo | undefined, path: string) => {
    if (target) {
      pathsByRepo.set(target, [...(pathsByRepo.get(target) ?? []), path])
    }
  }
  add(savedRepo(repo.id), worktreePath)
  for (const member of members ?? []) {
    if (member.kind === 'git') {
      add(savedRepo(member.repoId), member.checkoutPath)
    }
  }
  for (const target of pathsByRepo.keys()) {
    if (isFolderRepo(target) || getRepoExecutionHostId(target) !== LOCAL_EXECUTION_HOST_ID) {
      pathsByRepo.delete(target)
    }
  }
  return pathsByRepo
}

/**
 * Git still lists a local checkout whose files stay after a forget; record it, and a Task Folder's
 * member checkouts in their own repos, so none returns to the sidebar until re-imported.
 */
export function rememberForgottenWorktreePaths(
  store: ForgottenPathStore,
  repo: Repo,
  worktreePath: string,
  members: readonly TaskFolderMemberCheckout[] | undefined
): boolean {
  const pathsByRepo = localGitCheckoutPathsByRepo(store, repo, worktreePath, members)
  for (const [target, paths] of pathsByRepo) {
    store.updateRepo(target, {
      forgottenWorktreePaths: mergeExternalWorktreeInboxPaths(target.forgottenWorktreePaths, paths),
      // An earlier import would otherwise keep showing it.
      ...(target.importedExternalWorktreePaths
        ? {
            importedExternalWorktreePaths: subtractExternalWorktreeInboxPaths(
              target.importedExternalWorktreePaths,
              paths
            )
          }
        : {})
    })
  }
  return pathsByRepo.size > 0
}

/** Orca creating a checkout again at a forgotten path brings it back. */
export function releaseForgottenWorktreePaths(
  store: ForgottenPathStore,
  repo: Repo,
  worktreePath: string,
  members: readonly TaskFolderMemberCheckout[] | undefined
): void {
  for (const [target, paths] of localGitCheckoutPathsByRepo(store, repo, worktreePath, members)) {
    if (target.forgottenWorktreePaths?.length) {
      store.updateRepo(target, {
        forgottenWorktreePaths: subtractExternalWorktreeInboxPaths(
          target.forgottenWorktreePaths,
          paths
        )
      })
    }
  }
}
