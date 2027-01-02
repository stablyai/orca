import { githubRepoIdentityKey } from '#shared/github/repositories/repository-identity-key'
import type { GitHubRepositoryIdentity as OwnerRepo } from '#shared/github/repositories/repository-identity'
import {
  getGitHubApiRepositoryForRemoteUrl,
  getGitHubApiRepositoryForRemote
} from '../../repositories/github-api-repository-remote-probe'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { withRepositoryGitCause } from '../../../git/repository-git-cause'
import type { HostedReviewLocalGitOptions } from './../github-exec-scope'
import { readLocalUntrackedPushRefTips } from './local-untracked-push-refs'
import {
  getReviewBranchSource,
  getTrackedUpstreamBranch,
  getUntrackedPushRemoteNames
} from './tracked-upstream-branch'
import {
  shouldRetryTrackedUpstreamBranch,
  type TrackedUpstreamBranch
} from './tracked-upstream-cache'

export type BranchHead = {
  branch: TrackedUpstreamBranch
  headRepo: OwnerRepo
  configuredPush?: boolean
}

/**
 * Where a plain `git push` publishes this branch: branch.<name>.pushRemote, remote.pushDefault, a
 * separate pushurl, or a push refspec's destination. Null when config names no single GitHub head.
 */
async function getConfiguredPushHead(
  repoPath: string,
  branchName: string,
  connectionId: string | null | undefined,
  localGitOptions: HostedReviewLocalGitOptions,
  // Manual refresh re-reads only the branch's Git config; owner/repo identity caches stay independent.
  force = false
): Promise<BranchHead | null> {
  let source: Awaited<ReturnType<typeof getReviewBranchSource>>
  try {
    source = await getReviewBranchSource(repoPath, branchName, connectionId, localGitOptions, force)
  } catch {
    return null
  }
  if (source.pushBranchName === null) {
    return null
  }
  const repositories = await Promise.all(
    source.urls.map((url) =>
      getGitHubApiRepositoryForRemoteUrl(repoPath, url, connectionId, localGitOptions)
    )
  )
  const [headRepo] = repositories
  // A remote that pushes to several repositories proves no single head.
  if (
    !headRepo ||
    repositories.some(
      (repository) =>
        !repository || githubRepoIdentityKey(repository) !== githubRepoIdentityKey(headRepo)
    )
  ) {
    return null
  }
  return {
    branch: {
      remoteName: source.remoteName,
      branchName: source.pushBranchName ?? source.branchName
    },
    headRepo,
    configuredPush: true
  }
}

export function branchHeadKey(repo: OwnerRepo, branchName: string): string {
  return `${githubRepoIdentityKey(repo)}\0${branchName}`
}

/** The branch's %(upstream), when it names a head other than origin's same-named branch. */
async function getTrackedUpstreamHead(
  repoPath: string,
  branchName: string,
  connectionId: string | null | undefined,
  localGitOptions: HostedReviewLocalGitOptions,
  originHeadRepo: OwnerRepo | null,
  force = false
): Promise<BranchHead | 'unresolved-repository' | null> {
  const upstreamBranch = await getTrackedUpstreamBranch(
    repoPath,
    branchName,
    connectionId,
    localGitOptions,
    force
  )
  if (!upstreamBranch) {
    return null
  }
  const upstreamHeadRepo = await getGitHubApiRepositoryForRemote(
    repoPath,
    upstreamBranch.remoteName,
    connectionId,
    localGitOptions
  )
  if (!upstreamHeadRepo) {
    return 'unresolved-repository'
  }
  return shouldRetryTrackedUpstreamBranch(
    upstreamBranch,
    branchName,
    upstreamHeadRepo,
    originHeadRepo
  )
    ? { branch: upstreamBranch, headRepo: upstreamHeadRepo }
    : null
}

/** The fork `git push <fork> <branch>` without -u reached: only its remote-tracking ref records it. */
async function getUntrackedPushHead(
  repoPath: string,
  branchName: string,
  connectionId: string | null | undefined,
  localGitOptions: HostedReviewLocalGitOptions
): Promise<BranchHead | null> {
  const remoteNames = await getUntrackedPushRemoteNames(
    repoPath,
    branchName,
    connectionId,
    localGitOptions
  )
  if (!remoteNames.some((remoteName) => remoteName !== 'origin')) {
    return null
  }
  const localRef = `refs/heads/${branchName}`
  const remoteByRef = new Map(
    remoteNames.map((remoteName) => [`refs/remotes/${remoteName}/${branchName}`, remoteName])
  )
  let tips = await readLocalUntrackedPushRefTips(
    repoPath,
    branchName,
    remoteNames,
    connectionId,
    localGitOptions
  )
  if (!tips) {
    try {
      // Read live: a push moves these refs without changing the config that keys the cached snapshot.
      const args = [
        'for-each-ref',
        '--format=%(refname)%00%(objectname)',
        localRef,
        ...remoteByRef.keys()
      ]
      const { stdout } = await withRepositoryGitCause(
        repoPath,
        localGitOptions,
        { family: 'refs', reason: 'tracked-upstream', cache: 'uncached' },
        () => gitExecFileAsync(args, { cwd: repoPath, ...localGitOptions })
      )
      tips = new Map(
        stdout.split(/\r?\n/).map((line): [string, string] => {
          const [ref, oid = ''] = line.split('\0')
          return [ref, oid]
        })
      )
    } catch {
      return null
    }
  }
  if (tips.has(`refs/remotes/origin/${branchName}`)) {
    return null
  }
  const copies = await Promise.all(
    [...remoteByRef]
      .filter(([ref]) => tips.has(ref))
      .map(async ([ref, remoteName]) => ({
        remoteName,
        // A same-named branch elsewhere is this one only while both sit on the same commit.
        isLocalTip: tips.get(ref) === tips.get(localRef),
        headRepo: await getGitHubApiRepositoryForRemote(
          repoPath,
          remoteName,
          connectionId,
          localGitOptions
        )
      }))
  )
  const [copy, ...others] = copies.filter(({ headRepo }) => headRepo !== null)
  return copy?.headRepo && copy.isLocalTip && others.length === 0
    ? { branch: { remoteName: copy.remoteName, branchName }, headRepo: copy.headRepo }
    : null
}

/** Heads to try, in order, when origin's same-named branch has no review. */
export function secondaryHeadReaders(
  branch: Readonly<Parameters<typeof getUntrackedPushHead>>,
  originHeadRepo: OwnerRepo | null,
  force: boolean
): (() => Promise<BranchHead | 'unresolved-repository' | null>)[] {
  return [
    () => getTrackedUpstreamHead(...branch, originHeadRepo, force),
    () => getConfiguredPushHead(...branch, force),
    () => getUntrackedPushHead(...branch)
  ]
}
