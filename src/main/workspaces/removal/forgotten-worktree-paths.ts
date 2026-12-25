import type { OptionalStorePartsPick } from '../../persistence/loading-store/store-parts'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import type { TaskFolderMemberCheckout } from '../../../shared/project/task-folder/task-folder-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { Store } from '../../persistence/loading-store/store'
import { forgottenPathUpdate } from '../../persistence/tracking-repos/forgotten-path-update'

type ForgottenPathStore = Pick<Store, 'getRepos' | 'updateRepo'> &
  OptionalStorePartsPick<{ projects: 'updateLocalForgottenPaths' }>

function updatePaths(
  store: ForgottenPathStore,
  repo: Repo,
  worktreePath: string,
  members: readonly TaskFolderMemberCheckout[] | undefined,
  action: 'forget' | 'release'
): boolean {
  if (getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
    return false
  }
  const paths = new Map<string, string[]>([[repo.id, [worktreePath]]])
  for (const member of members ?? []) {
    if (member.kind === 'git' && member.repoId !== undefined) {
      const existing = paths.get(member.repoId)
      if (existing) {
        existing.push(member.checkoutPath)
      } else {
        paths.set(member.repoId, [member.checkoutPath])
      }
    }
  }
  if (store.parts?.projects?.updateLocalForgottenPaths) {
    return store.parts.projects.updateLocalForgottenPaths(paths, action)
  }

  // Runtime adapters without the indexed store operation still read current rows once.
  let changed = false
  for (const target of store.getRepos()) {
    const checkouts = paths.get(target.id)
    if (!checkouts || getRepoExecutionHostId(target) !== LOCAL_EXECUTION_HOST_ID) {
      continue
    }
    const update = forgottenPathUpdate(target, checkouts, action)
    if (update) {
      store.updateRepo(target, update)
      changed = true
    }
  }
  return changed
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
  return updatePaths(store, repo, worktreePath, members, 'forget')
}

/** Orca creating a checkout again at a forgotten path brings it back. */
export function releaseForgottenWorktreePaths(
  store: ForgottenPathStore,
  repo: Repo,
  worktreePath: string,
  members: readonly TaskFolderMemberCheckout[] | undefined
): void {
  updatePaths(store, repo, worktreePath, members, 'release')
}
