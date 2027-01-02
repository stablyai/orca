import type { GitHubPrStartPoint } from '#shared/worktree/types'
import type { Repo } from '#shared/repository/repo-types'
import {
  resolveRepoPrStartPoint,
  type PrStartPointRequest
} from '../../../github/pull-requests/start-points/repo-pr-start-point'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import {
  getLocalProjectGitExecOptions,
  getLocalProjectGhExecOptions
} from '../../../workspaces/execution-host/project-runtime-git-options'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { requireRepoLocalGitRoute } from '../../../workspaces/execution-host/repo-execution-host'
import type { ProjectRuntimeResolutionStore } from '../../../workspaces/execution-host/local-project-runtime-resolution'
import { reviewStartPointFailure } from '#shared/worktree/hosted-review/review-start-point-failure-copy'

export type RuntimeGitHubWorktreeBaseArgs = { repoSelector: string } & PrStartPointRequest

export async function resolveRuntimeGitHubWorktreeBase(
  args: RuntimeGitHubWorktreeBaseArgs,
  deps: {
    store: ProjectRuntimeResolutionStore | null
    resolveRepo: (selector: string) => Promise<Repo>
  }
): Promise<GitHubPrStartPoint | { error: string }> {
  if (!deps.store) {
    throw new Error('runtime_unavailable')
  }
  let repo: Repo
  try {
    repo = await deps.resolveRepo(args.repoSelector)
  } catch {
    return reviewStartPointFailure('repoNotFound')
  }
  if (isFolderRepo(repo)) {
    return reviewStartPointFailure('folderUnsupported')
  }
  // Use shared host gating: executionHostId may be a row's only SSH marker.
  requireRepoLocalGitRoute(repo)
  const localGitExecOptions = getLocalProjectGitExecOptions(deps.store, repo)
  const ghOptions = getLocalProjectGhExecOptions(deps.store, repo)
  const gitExec = (gitArgs: string[]) => gitExecFileAsync(gitArgs, localGitExecOptions)
  return resolveRepoPrStartPoint(repo, args, {
    connectionId: null,
    wslDistro: localGitExecOptions.wslDistro,
    ghOptions,
    gitExec,
    gitExecOptions: () => localGitExecOptions
  })
}
