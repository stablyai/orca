import type { GitHubPrStartPoint } from '#shared/worktree/types'
import type { Repo } from '#shared/repository/repo-types'
import type {
  LocalProjectGhExecOptions,
  LocalProjectGitExecOptions
} from '../../../workspaces/execution-host/project-runtime-git-options'
import { fetchGitHubPullRequestHeadRef, fetchPrHeadTrackingRef } from './pr-head-tracking-ref'
import { resolveGitHubPrStartPoint } from './pr-start-point'
import { resolvePrStartPointUnlessWslStopped } from './pr-start-point-wsl-gate'
import { resolveGitHubReviewHeadRemote } from './review-head-remote'

export type PrStartPointRequest = {
  prNumber: number
  headRefName?: string
  baseRefName?: string
  isCrossRepository?: boolean
  /** The user creating or launching from the PR: it may start a stopped WSL distro. */
  wakeWslDistro?: boolean
}

type PrStartPointRepoAccess = {
  connectionId: string | null
  wslDistro: string | undefined
  ghOptions: Partial<LocalProjectGhExecOptions> | undefined
  gitExec: (args: string[]) => Promise<{ stdout: string; stderr: string }>
  /** Asked for at each fetch. */
  gitExecOptions: () => LocalProjectGitExecOptions
}

/** Where a new workspace for a PR starts. The desktop and its paired clients both ask here. */
export function resolveRepoPrStartPoint(
  repo: Repo,
  request: PrStartPointRequest,
  access: PrStartPointRepoAccess
): Promise<GitHubPrStartPoint | { error: string }> {
  const { connectionId, ghOptions, gitExec, gitExecOptions } = access
  // A push-target ensure asks unprompted; it must not start a stopped distro.
  return resolvePrStartPointUnlessWslStopped(
    { path: repo.path, wslDistro: access.wslDistro },
    { wakeWslDistro: request.wakeWslDistro },
    () =>
      resolveGitHubPrStartPoint({
        repoPath: repo.path,
        prNumber: request.prNumber,
        headRefName: request.headRefName,
        baseRefName: request.baseRefName,
        isCrossRepository: request.isCrossRepository,
        issueSourcePreference: repo.issueSourcePreference,
        connectionId,
        localGitOptions: ghOptions,
        gitExec,
        fetchRemoteTrackingRef: (remote, branch, targetBranch) =>
          fetchPrHeadTrackingRef(repo, remote, branch, targetBranch, {
            localGitExecOptions: gitExecOptions()
          }),
        fetchPullRequestHeadRef: (remote, prNumber, targetBranch) =>
          fetchGitHubPullRequestHeadRef(repo, remote, prNumber, targetBranch, {
            localGitExecOptions: gitExecOptions()
          }),
        // Share source preference and hosting identity across local, WSL and SSH creation.
        resolveRemote: () =>
          resolveGitHubReviewHeadRemote({
            repoPath: repo.path,
            issueSourcePreference: repo.issueSourcePreference,
            connectionId,
            localGitOptions: ghOptions,
            gitExec
          })
      })
  )
}
