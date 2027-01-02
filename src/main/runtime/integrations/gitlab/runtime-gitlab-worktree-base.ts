import type { GitLabMrStartPoint } from '#shared/worktree/types'
import { isMissingRemoteRefGitError } from '#shared/git/refs/git-missing-remote-ref'
import { gitFetchFailureReason } from '#shared/git/remotes/git-remote-error'
import type { Repo } from '#shared/repository/repo-types'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { requireRepoLocalGitRoute } from '../../../workspaces/execution-host/repo-execution-host'
import { fetchReviewHead } from '../../../git/remotes/compare-base-ref-fetch'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { getProjectRefForRemote } from '../../../gitlab/projects/gitlab-project-ref-resolution'
import { getWorkItemByProjectRef } from '../../../gitlab/work-items/work-item-queries'
import { getGlabKnownHosts } from '../../../gitlab/projects/gitlab-known-host-probe'
import {
  getLocalProjectGitExecOptions,
  getLocalProjectWorktreeGitOptions
} from '../../../workspaces/execution-host/project-runtime-git-options'
import type { ProjectRuntimeResolutionStore } from '../../../workspaces/execution-host/local-project-runtime-resolution'
import { resolveRuntimeGitLabForkMrBase } from './runtime-gitlab-fork-mr-base'
import { resolveRuntimeGitLabIssueSourceRemote } from './runtime-gitlab-issue-source-remote'
import { reviewStartPointFailure } from '#shared/worktree/hosted-review/review-start-point-failure-copy'
import { errorMessage } from '#shared/errors/error-message'
import { getMergeRequestPushTarget } from '../../../gitlab/merge-requests/merge-request-push-target'
import { recordPullRequestForkLookup } from '../../../github/pull-requests/start-points/unknown-pull-request-forks'
import { resolvePrStartPointUnlessWslStopped } from '../../../github/pull-requests/start-points/pr-start-point-wsl-gate'

export type RuntimeGitLabWorktreeBaseArgs = {
  repoSelector: string
  mrIid: number
  sourceBranch?: string
  targetBranch?: string
  isCrossRepository?: boolean
  /** The user creating from the MR: it may start a stopped WSL distro. */
  wakeWslDistro?: boolean
}

type RuntimeGitLabWorktreeBaseResult = GitLabMrStartPoint | { error: string }

export async function resolveRuntimeGitLabWorktreeBase(
  args: RuntimeGitLabWorktreeBaseArgs,
  deps: {
    store: ProjectRuntimeResolutionStore | null
    resolveRepo: (selector: string) => Promise<Repo>
  }
): Promise<RuntimeGitLabWorktreeBaseResult> {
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
  const localWorktreeGitOptions = getLocalProjectWorktreeGitOptions(deps.store, repo)
  // Source Control's push-target ensure asks unprompted; it must not start a stopped distro.
  return resolvePrStartPointUnlessWslStopped(
    { path: repo.path, wslDistro: localGitExecOptions.wslDistro },
    { wakeWslDistro: args.wakeWslDistro },
    () => resolveGitLabMrBaseInRepo(repo, args, localGitExecOptions, localWorktreeGitOptions)
  )
}

async function resolveGitLabMrBaseInRepo(
  repo: Repo,
  args: RuntimeGitLabWorktreeBaseArgs,
  localGitExecOptions: ReturnType<typeof getLocalProjectGitExecOptions>,
  localWorktreeGitOptions: ReturnType<typeof getLocalProjectWorktreeGitOptions>
): Promise<RuntimeGitLabWorktreeBaseResult> {
  const gitExec = (gitArgs: string[]) => gitExecFileAsync(gitArgs, localGitExecOptions)
  let sourceBranch = args.sourceBranch?.trim() ?? ''
  let targetBranch = args.targetBranch?.trim() ?? ''
  let isCrossRepository = args.isCrossRepository
  if (!sourceBranch) {
    let discoveryRemote: string
    try {
      discoveryRemote = await resolveRuntimeGitLabIssueSourceRemote(
        repo.path,
        repo.issueSourcePreference,
        localWorktreeGitOptions
      )
    } catch (error) {
      return { error: error instanceof Error ? error.message : 'Could not resolve git remote.' }
    }
    const knownHosts = await getGlabKnownHosts(null, localWorktreeGitOptions)
    const projectRef = await getProjectRefForRemote(
      repo.path,
      discoveryRemote,
      knownHosts,
      null,
      localWorktreeGitOptions
    )
    if (!projectRef) {
      return reviewStartPointFailure('gitlab.projectNotFound')
    }
    const item = await getWorkItemByProjectRef(
      repo.path,
      projectRef,
      args.mrIid,
      'mr',
      null,
      localWorktreeGitOptions
    )
    if (!item || item.type !== 'mr') {
      return reviewStartPointFailure('gitlab.mrNotFound', { number: args.mrIid })
    }
    sourceBranch = (item.branchName ?? '').trim()
    targetBranch = (item.baseRefName ?? '').trim()
    if (!sourceBranch) {
      return reviewStartPointFailure('gitlab.mrSourceBranchMissing', { number: args.mrIid })
    }
    isCrossRepository ||= item.isCrossRepository
  }
  let remote: string
  try {
    remote = await resolveRuntimeGitLabIssueSourceRemote(
      repo.path,
      repo.issueSourcePreference,
      localWorktreeGitOptions
    )
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Could not resolve git remote.' }
  }
  const pushTarget = { remoteName: remote, branchName: sourceBranch }
  const resolveMrHead = async (): Promise<RuntimeGitLabWorktreeBaseResult> => {
    // Never rejects, so it can run beside the fetch.
    const findingHeadTarget =
      isCrossRepository === false
        ? pushTarget
        : getMergeRequestPushTarget(repo.path, remote, args.mrIid, localWorktreeGitOptions)
    const result = await resolveRuntimeGitLabForkMrBase({
      repo,
      remote,
      mrIid: args.mrIid,
      localGitExecOptions,
      gitExec,
      targetBranch
    })
    if ('error' in result) {
      return result
    }
    const headTarget = await findingHeadTarget
    recordPullRequestForkLookup(
      repo.path,
      args.mrIid,
      headTarget ? null : { branchName: sourceBranch, headSha: result.baseBranch },
      'gitlab'
    )
    return {
      ...result,
      branchNameOverride: sourceBranch,
      // Lets the create keep the name when a stale tracking ref outlives the deleted branch.
      ...(headTarget ? { pushTarget: headTarget } : {})
    }
  }
  if (isCrossRepository) {
    return resolveMrHead()
  }
  let compareBaseRef: string | undefined
  try {
    compareBaseRef = await fetchReviewHead({
      remote,
      targetBranch,
      headRefspec: `+refs/heads/${sourceBranch}:refs/remotes/${remote}/${sourceBranch}`,
      gitOptions: localGitExecOptions
    })
  } catch (error) {
    if (isMissingRemoteRefGitError(error)) {
      return resolveMrHead()
    }
    const message = errorMessage(error)
    return reviewStartPointFailure('fetchFailed', {
      ref: `${remote}/${sourceBranch}`,
      detail: gitFetchFailureReason(message)
    })
  }
  const remoteRef = `${remote}/${sourceBranch}`
  try {
    await gitExec(['rev-parse', '--verify', remoteRef])
  } catch {
    return reviewStartPointFailure('remoteRefMissing', { ref: remoteRef })
  }
  return {
    baseBranch: remoteRef,
    ...(compareBaseRef ? { compareBaseRef } : {}),
    branchNameOverride: sourceBranch,
    pushTarget
  }
}
