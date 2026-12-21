import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../shared/repository/repo-types'
import { mergeExternalWorktreeInboxPaths } from '../../../../shared/worktree/visibility/external-worktree-inbox'
import type { Store } from '../../../persistence/loading-store/store'

/**
 * Git still lists a local checkout whose files stay after a forget; record it, and a Task Folder's
 * member checkouts in their own repos, so none returns to the sidebar until re-imported.
 */
export function rememberForgottenWorktreePaths(
  store: Pick<Store, 'getRepos' | 'updateRepo'>,
  repo: Repo,
  worktreePath: string,
  members: readonly TaskFolderMemberCheckout[] | undefined
): void {
  const pathsByRepo = new Map<Repo, string[]>([[repo, [worktreePath]]])
  for (const member of members ?? []) {
    const memberRepo =
      member.kind === 'git' && member.repoId
        ? store
            .getRepos()
            .find(
              (candidate) =>
                candidate.id === member.repoId &&
                getRepoExecutionHostId(candidate) === getRepoExecutionHostId(repo)
            )
        : undefined
    if (memberRepo) {
      pathsByRepo.set(memberRepo, [...(pathsByRepo.get(memberRepo) ?? []), member.checkoutPath])
    }
  }
  for (const [target, paths] of pathsByRepo) {
    if (isFolderRepo(target) || getRepoExecutionHostId(target) !== LOCAL_EXECUTION_HOST_ID) {
      continue
    }
    store.updateRepo(target, {
      forgottenWorktreePaths: mergeExternalWorktreeInboxPaths(target.forgottenWorktreePaths, paths)
    })
  }
}
