import { lstat, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  getRepoIdFromWorktreeId,
  getRepoMainWorktreeId,
  worktreeIdsShareCheckout
} from '../../../shared/worktree/id'
import { readGitCommandFailureStderr } from '../../../shared/git/commands/git-command-failure-text'
import { isENOENT } from '../../filesystem/local-file-io/filesystem-path-containment'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import type { Store } from '../../persistence/loading-store/store'
import { isWslMoveRepoBlocked } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-background-backoff'
import { isWorktreeMetaOwnedByRepo } from './worktree-metadata-ownership'

async function hasNoGitMarker(path: string): Promise<boolean> {
  try {
    if (!(await stat(path)).isDirectory()) {
      return false
    }
  } catch {
    return false
  }
  try {
    // lstat keeps a broken .git symlink from looking like a removed checkout.
    await lstat(join(path, '.git'))
    return false
  } catch (error) {
    return isENOENT(error)
  }
}

export async function reopenGitProjectAsFolder(
  store: Pick<Store, 'getRepos' | 'getAllWorktreeMeta' | 'updateRepo'>,
  repo: Repo
): Promise<Repo> {
  if (
    isFolderRepo(repo) ||
    getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID ||
    isWslMoveRepoBlocked(repo)
  ) {
    return repo
  }
  if (!(await hasNoGitMarker(repo.path))) {
    return repo
  }
  try {
    await gitExecFileAsync(['rev-parse', '--is-inside-work-tree'], {
      cwd: repo.path,
      hostGit: true,
      timeout: 10_000
    })
    return repo
  } catch (error) {
    if (!readGitCommandFailureStderr(error)?.startsWith('fatal: not a git repository')) {
      return repo
    }
  }
  if (!(await hasNoGitMarker(repo.path))) {
    return repo
  }
  const owners = store.getRepos().filter((entry) => entry.id === repo.id)
  const current = owners.find(
    (entry) => getRepoExecutionHostId(entry) === getRepoExecutionHostId(repo)
  )
  if (!current || current.path !== repo.path) {
    throw new Error('The project changed while Orca was checking it. Open the folder again.')
  }
  if (isFolderRepo(current) || isWslMoveRepoBlocked(current)) {
    return current
  }
  const rootId = getRepoMainWorktreeId(current)
  const hasLinkedWorkspaces = Object.entries(store.getAllWorktreeMeta()).some(
    ([id, meta]) =>
      getRepoIdFromWorktreeId(id) === current.id &&
      !worktreeIdsShareCheckout(id, rootId) &&
      isWorktreeMetaOwnedByRepo(current, meta, owners.length)
  )
  // Switching the catalog would hide other checkouts and their saved tabs.
  if (hasLinkedWorkspaces) {
    throw new Error(
      'This project has other Git workspaces. Their checkout needs to be restored before changing the project to a folder.'
    )
  }
  return store.updateRepo(current, { kind: 'folder' }) ?? current
}
