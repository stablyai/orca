import { resolve } from 'node:path'
import type { Repo } from '../../../shared/repository/repo-types'
import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { TaskSourceContext } from '../../../shared/work-items/task-source-context'
import type { Store } from '../../persistence/loading-store/store'
import type { LocalGitExecOptions } from '../../gitlab/projects/gitlab-known-host-probe'
import { getLocalProjectWorktreeGitOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import { assertWslBridgePathOnline } from '../../wsl/host-lifecycle/wsl-bridge-offline'
import { guardWslUncPathAccess } from '../../wsl/filesystem/wsl-unc-access-gate'
import type { HostedReviewExecutionOptions } from '../../source-control/hosted-review-git-options'

export type GitLabRepoSelectorArgs = {
  repoPath: string
  repoId?: string | null
  sourceContext?: TaskSourceContext | null
  repoOwnerExecutionHostId?: string
}

function findRegisteredGitLabRepo(args: GitLabRepoSelectorArgs, store: Store): Repo | undefined {
  const sourceRepoId =
    args.sourceContext?.provider === 'gitlab' ? args.sourceContext.repoId?.trim() : null
  const repoId = args.repoId?.trim() || sourceRepoId || null
  if (args.repoOwnerExecutionHostId) {
    const resolvedRepoPath = resolve(args.repoPath)
    const matches = store
      .getRepos()
      .filter(
        (repo) =>
          (!repoId || repo.id === repoId) &&
          resolve(repo.path) === resolvedRepoPath &&
          getRepoExecutionHostId(repo) === args.repoOwnerExecutionHostId
      )
    return matches.length === 1 ? matches[0] : undefined
  }
  if (repoId) {
    const repo = store.getRepo(repoId)
    if (repo) {
      return repo
    }
  }
  const resolvedRepoPath = resolve(args.repoPath)
  return store.getRepos().find((r) => resolve(r.path) === resolvedRepoPath)
}

// Require registered paths and the captured host so same-path twins cannot receive cross-host mutations.
export function assertRegisteredRepo(args: GitLabRepoSelectorArgs, store: Store): Repo {
  const repo = findRegisteredGitLabRepo(args, store)
  if (!repo) {
    throw new Error('Access denied: unknown repository path')
  }
  if (
    args.sourceContext?.provider === 'gitlab' &&
    args.sourceContext.hostId !== getRepoExecutionHostId(repo)
  ) {
    throw new Error('Access denied: GitLab source host does not match repository host')
  }
  return repo
}

export function repoConnectionId(repo: Repo): string | null {
  return repo.connectionId ?? null
}

export function localGitOptionArgs(store: Store, repo: Repo): [] | [LocalGitExecOptions] {
  // glab runs cwd-less with only the distro: refuse an offline bridge project by its path.
  assertWslBridgePathOnline(repo.path)
  const localGitOptions = getLocalProjectWorktreeGitOptions(store, repo)
  return localGitOptions.wslDistro ? [{ wslDistro: localGitOptions.wslDistro }] : []
}

/** A list or picker read refuses a stopped WSL distro unless a user act asks to wake it (E9). */
export function readGitLabRepoUnlessWslStopped<T>(
  store: Store,
  repo: Repo,
  read: (localGitArgs: [] | [LocalGitExecOptions]) => Promise<T>,
  wakeWslDistro: boolean | undefined
): Promise<T> {
  const localGitArgs = localGitOptionArgs(store, repo)
  return guardWslUncPathAccess(repo.path, () => read(localGitArgs), {
    wslDistro: localGitArgs[0]?.wslDistro,
    wake: wakeWslDistro === true
  })
}

export function hostedReviewOptionArgs(
  store: Store,
  repo: Repo
): [] | [HostedReviewExecutionOptions] {
  assertWslBridgePathOnline(repo.path)
  const localGitOptions = getLocalProjectWorktreeGitOptions(store, repo)
  return localGitOptions.wslDistro
    ? [{ localGitExecOptions: { wslDistro: localGitOptions.wslDistro } }]
    : []
}
