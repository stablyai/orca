import type { GitLabProjectRef } from '../../../../shared/gitlab/gitlab-types'
import type { GitLabMrStartPoint } from '../../../../shared/worktree/types'
import { isMissingRemoteRefGitError } from '../../../../shared/git/refs/git-missing-remote-ref'
import type { Repo } from '../../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { requireRepoLocalGitRoute } from '../../../workspaces/execution-host/repo-execution-host'
import { fetchReviewHead } from '../../../git/remotes/compare-base-ref-fetch'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { getProjectRefForRemote } from '../../../gitlab/projects/gitlab-project-ref-resolution'
import { getWorkItemByProjectRef } from '../../../gitlab/work-items/work-item-queries'
import {
  getGlabHostSubfolder,
  getGlabKnownHosts
} from '../../../gitlab/projects/gitlab-known-host-probe'
import {
  getLocalProjectGitExecOptions,
  getLocalProjectWorktreeGitOptions
} from '../../../workspaces/execution-host/project-runtime-git-options'
import type { ProjectRuntimeResolutionStore } from '../../../workspaces/execution-host/local-project-runtime-resolution'
import { resolveRuntimeGitLabForkMrBase } from './runtime-gitlab-fork-mr-base'
import { resolveRuntimeGitLabIssueSourceRemote } from './runtime-gitlab-issue-source-remote'
import { reviewStartPointFailure } from '../../../../shared/worktree/hosted-review/review-start-point-failure-copy'
import { errorMessage } from '../../../../shared/errors/error-message'
import { resolvePrStartPointUnlessWslStopped } from '../../../github/pull-requests/start-points/pr-start-point-wsl-gate'

export type RuntimeGitLabWorktreeBaseArgs = {
  repoSelector: string
  mrIid: number
  sourceBranch?: string
  targetBranch?: string
  isCrossRepository?: boolean
  expectedProjectRef?: GitLabProjectRef
  /** The user creating from the MR: it may start a stopped WSL distro. */
  wakeWslDistro?: boolean
}

function normalizeGitLabPathSegment(value: string | undefined): string {
  return (value ?? '')
    .trim()
    .replace(/^\/+|\/+$/g, '')
    .toLowerCase()
}

function canonicalizeGitLabProjectRef(
  ref: GitLabProjectRef,
  localWorktreeGitOptions: ReturnType<typeof getLocalProjectWorktreeGitOptions>,
  allowConfiguredSubfolderFallback: boolean
): { host: string; path: string; subfolder: string } {
  const host = ref.host.trim().toLowerCase()
  const subfolder =
    ref.subfolder !== undefined
      ? normalizeGitLabPathSegment(ref.subfolder)
      : allowConfiguredSubfolderFallback
        ? normalizeGitLabPathSegment(getGlabHostSubfolder(ref.host, null, localWorktreeGitOptions))
        : ''
  return {
    host,
    path: normalizeGitLabPathSegment(ref.path),
    subfolder
  }
}

function sameGitLabProjectRef(
  left: GitLabProjectRef,
  right: GitLabProjectRef,
  localWorktreeGitOptions: ReturnType<typeof getLocalProjectWorktreeGitOptions>,
  leftAllowConfiguredSubfolderFallback: boolean
): boolean {
  const a = canonicalizeGitLabProjectRef(
    left,
    localWorktreeGitOptions,
    leftAllowConfiguredSubfolderFallback
  )
  const b = canonicalizeGitLabProjectRef(right, localWorktreeGitOptions, true)
  return a.host === b.host && a.path === b.path && a.subfolder === b.subfolder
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
  let isCrossRepository = args.isCrossRepository === true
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
  if (!sourceBranch || args.expectedProjectRef) {
    const knownHosts = await getGlabKnownHosts(null, localWorktreeGitOptions)
    const projectRef = await getProjectRefForRemote(
      repo.path,
      remote,
      knownHosts,
      null,
      localWorktreeGitOptions
    )
    if (!projectRef) {
      return reviewStartPointFailure('gitlab.projectNotFound')
    }
    if (args.expectedProjectRef) {
      const remoteUrl = await gitExec(['remote', 'get-url', remote]).then(
        ({ stdout }) => stdout.trim(),
        () => ''
      )
      const destinationIsHttp = /^https?:\/\//i.test(remoteUrl)
      if (
        !sameGitLabProjectRef(
          projectRef,
          args.expectedProjectRef,
          localWorktreeGitOptions,
          !destinationIsHttp
        )
      ) {
        return reviewStartPointFailure('gitlab.projectMismatch')
      }
    }
    if (!sourceBranch) {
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
      if (item.isCrossRepository === true) {
        isCrossRepository = true
      }
    }
  }
  if (isCrossRepository) {
    const forkResult = await resolveRuntimeGitLabForkMrBase({
      repo,
      remote,
      mrIid: args.mrIid,
      localGitExecOptions,
      gitExec,
      targetBranch
    })
    if ('error' in forkResult) {
      return forkResult
    }
    return {
      ...forkResult,
      ...(sourceBranch ? { branchNameOverride: sourceBranch } : {})
    }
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
    const message = errorMessage(error)
    if (isMissingRemoteRefGitError(error)) {
      const forkResult = await resolveRuntimeGitLabForkMrBase({
        repo,
        remote,
        mrIid: args.mrIid,
        localGitExecOptions,
        gitExec,
        targetBranch
      })
      if (!('error' in forkResult)) {
        return {
          ...forkResult,
          ...(sourceBranch ? { branchNameOverride: sourceBranch } : {})
        }
      }
      return forkResult
    }
    return reviewStartPointFailure('fetchFailed', {
      ref: `${remote}/${sourceBranch}`,
      detail: message.split('\n')[0]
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
    pushTarget: { remoteName: remote, branchName: sourceBranch },
    branchNameOverride: sourceBranch
  }
}
