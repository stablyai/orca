import type { GitHubPrStartPoint } from '#shared/worktree/types'
import type { Repo } from '#shared/repository/repo-types'
import {
  fetchPrHeadTrackingRef,
  fetchGitHubPullRequestHeadRef
} from '../../../github/pull-requests/start-points/pr-head-tracking-ref'
import { resolveGitHubPrStartPoint } from '../../../github/pull-requests/start-points/pr-start-point'
import type { StartPointGitExec } from '../../../github/pull-requests/start-points/settled-pr-branch'
import { resolvePrStartPointUnlessWslStopped } from '../../../github/pull-requests/start-points/pr-start-point-wsl-gate'
import { resolveGitHubReviewHeadRemote } from '../../../github/pull-requests/start-points/review-head-remote'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import {
  getLocalProjectGitExecOptions,
  getLocalProjectGhExecOptions
} from '../../../workspaces/execution-host/project-runtime-git-options'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { requireRepoLocalGitRoute } from '../../../workspaces/execution-host/repo-execution-host'
import type { ProjectRuntimeResolutionStore } from '../../../workspaces/execution-host/local-project-runtime-resolution'
import { reviewStartPointFailure } from '#shared/worktree/hosted-review/review-start-point-failure-copy'

export type RuntimeGitHubWorktreeBaseArgs = {
  repoSelector: string
  prNumber: number
  headRefName?: string
  baseRefName?: string
  isCrossRepository?: boolean
  state?: string
  /** The user creating or launching from the PR: it may start a stopped WSL distro. */
  wakeWslDistro?: boolean
}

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
  const localGhOptions = getLocalProjectGhExecOptions(deps.store, repo)
  const gitExec: StartPointGitExec = (gitArgs, options) =>
    gitExecFileAsync(gitArgs, { ...localGitExecOptions, ...options })
  const resolveRemote = (): Promise<string> =>
    resolveGitHubReviewHeadRemote({
      repoPath: repo.path,
      issueSourcePreference: repo.issueSourcePreference,
      connectionId: null,
      localGitOptions: localGhOptions,
      gitExec
    })
  const fetchRemoteTrackingRef = (remote: string, branch: string, targetBranch: string) =>
    fetchPrHeadTrackingRef(repo, remote, branch, targetBranch, { localGitExecOptions })
  const fetchPullRequestHeadRef = (remote: string, prNumber: number, targetBranch: string) =>
    fetchGitHubPullRequestHeadRef(repo, remote, prNumber, targetBranch, {
      localGitExecOptions
    })
  // A paired client's push-target ensure asks unprompted; it must not start a stopped distro.
  return resolvePrStartPointUnlessWslStopped(
    { path: repo.path, wslDistro: localGitExecOptions.wslDistro },
    { wakeWslDistro: args.wakeWslDistro },
    () =>
      resolveGitHubPrStartPoint({
        repoPath: repo.path,
        prNumber: args.prNumber,
        headRefName: args.headRefName,
        baseRefName: args.baseRefName,
        isCrossRepository: args.isCrossRepository,
        state: args.state,
        issueSourcePreference: repo.issueSourcePreference,
        connectionId: null,
        localGitOptions: localGhOptions,
        gitExec,
        fetchRemoteTrackingRef,
        fetchPullRequestHeadRef,
        resolveRemote
      })
  )
}
