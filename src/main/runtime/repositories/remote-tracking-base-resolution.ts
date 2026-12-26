import { isShowRefNoMatchError } from '../../../shared/git/refs/git-show-ref-no-match'
import { isSafeGitRefName } from '../../../shared/git/status/git-status-upstream-ref'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { withRepositoryGitCause } from '../../git/repository-git-cause'
import { canQueryRemoteBranchName } from '../../git/refs/resolution/branch-conflict-ref-probes'
import { isFullGitObjectId } from '../../git/refs/resolution/commit-object-ref'
import {
  gitExecOptions,
  type LocalGitExecOptions
} from '../../git/refs/resolution/repo-default-base-ref'
import {
  readSignedCachedRemoteNames,
  rememberSignedRemoteNames
} from '../../git/remotes/remote-name-listing'
import { probeLocalExactCommitRef } from '../../git/worktrees/creation/worktree-base-ref-probe'
import type { RemoteFetchResult, RemoteTrackingBase } from './runtime-remote-fetch-controller'

function trackingBaseOn(remote: string, branch: string): RemoteTrackingBase {
  return { remote, branch, ref: `refs/remotes/${remote}/${branch}`, base: `${remote}/${branch}` }
}

// A stale unsigned listing can point a new checkout at the wrong remote.
async function verifiedRemoteNames(
  repoPath: string,
  gitOptions: LocalGitExecOptions
): Promise<string[]> {
  const listingOptions = {
    ...(gitOptions.wslDistro ? { wslDistro: gitOptions.wslDistro } : {}),
    ...(gitOptions.admissionTier ? { admissionTier: gitOptions.admissionTier } : {})
  }
  const { remotes: cached, configSignature } = await readSignedCachedRemoteNames(
    repoPath,
    listingOptions
  )
  if (cached !== null) {
    return cached
  }
  if (gitOptions.canStart && !gitOptions.canStart()) {
    return []
  }
  const { stdout } = await withRepositoryGitCause(
    repoPath,
    gitOptions,
    { family: 'refs', reason: 'remote-probe', cache: 'miss' },
    () => gitExecFileAsync(['remote'], gitExecOptions(repoPath, gitOptions))
  )
  const remotes = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  await rememberSignedRemoteNames(repoPath, remotes, configSignature, listingOptions)
  return remotes
}

export async function resolveRemoteTrackingBase(
  repoPath: string,
  baseBranch: string,
  gitOptions: LocalGitExecOptions = {}
): Promise<RemoteTrackingBase | null> {
  const remoteRefPrefix = 'refs/remotes/'
  if (baseBranch.startsWith('refs/') && !baseBranch.startsWith(remoteRefPrefix)) {
    return null
  }
  const shortBaseBranch = baseBranch.startsWith(remoteRefPrefix)
    ? baseBranch.slice(remoteRefPrefix.length)
    : baseBranch
  if (
    shortBaseBranch.indexOf('/') <= 0 ||
    shortBaseBranch.endsWith('/') ||
    !isSafeGitRefName(`${remoteRefPrefix}${shortBaseBranch}`)
  ) {
    return null
  }
  try {
    const remotes = await verifiedRemoteNames(repoPath, gitOptions)
    const remote = remotes
      .filter((candidate) => shortBaseBranch.startsWith(`${candidate}/`))
      .sort((a, b) => b.length - a.length)[0]
    if (!remote) {
      return null
    }
    const branch = shortBaseBranch.slice(remote.length + 1)
    return branch ? trackingBaseOn(remote, branch) : null
  } catch {
    return null
  }
}

/** Whether a base may be a bare branch name, not a commit id, full ref or revision expression. */
export function canNameRemoteBranch(base: string): boolean {
  return !base.startsWith('refs/') && !isFullGitObjectId(base) && canQueryRemoteBranchName(base)
}

/** The already fetched branch a saved bare name means: origin's, else the only remote's. */
export async function findFetchedRemoteBase(
  repoPath: string,
  branch: string,
  gitOptions: LocalGitExecOptions
): Promise<RemoteTrackingBase | null> {
  if (branch === 'HEAD' || !canNameRemoteBranch(branch)) {
    return null
  }
  const remotes = await verifiedRemoteNames(repoPath, gitOptions)
  const remote = remotes.length === 1 ? remotes[0] : remotes.find((name) => name === 'origin')
  const base =
    remote &&
    (await resolveRemoteTrackingBase(repoPath, `refs/remotes/${remote}/${branch}`, gitOptions))
  if (!base || base.remote !== remote) {
    return null
  }
  const { status } = await probeLocalExactCommitRef(repoPath, base.ref, gitOptions)
  return status === 'present' ? base : null
}

/** The remote branch meant by a bare name this clone has no branch, tag or commit for. */
export async function resolveRemoteOnlyBase(
  repoPath: string,
  branch: string,
  gitOptions: LocalGitExecOptions,
  refresh: (base: RemoteTrackingBase) => Promise<RemoteFetchResult>,
  fetchRemote: () => Promise<void>
): Promise<RemoteTrackingBase | null> {
  if (!canNameRemoteBranch(branch)) {
    return null
  }
  // Preserve Git's precedence even for non-commit tags and objects only brought in by fetch.
  await fetchRemote()
  try {
    await gitExecFileAsync(
      ['rev-parse', '--verify', '--quiet', branch],
      gitExecOptions(repoPath, gitOptions)
    )
    return null
  } catch (error) {
    if (!isShowRefNoMatchError(error)) {
      throw new Error(`Could not verify base ref "${branch}".`)
    }
  }
  // The caller already ruled out a local branch. Don't mistake a broken tag for a remote base.
  const tag = await probeLocalExactCommitRef(repoPath, `refs/tags/${branch}`, gitOptions)
  if (tag.status === 'unknown') {
    throw new Error(`Could not verify base ref "refs/tags/${branch}".`)
  }
  if (tag.status === 'present') {
    return null
  }
  const remotes = await verifiedRemoteNames(repoPath, gitOptions)
  // A single-branch clone can have the fork's tracking ref before it has origin's.
  const remote = remotes.includes('origin') ? 'origin' : remotes[0]
  if (!remote) {
    return null
  }
  if (remote !== 'origin' && remotes.length > 1) {
    throw new Error(
      `Choose a remote for base branch "${branch}", for example "${remote}/${branch}".`
    )
  }
  const base = trackingBaseOn(remote, branch)
  if (remote.startsWith('-') || !isSafeGitRefName(base.ref)) {
    return null
  }
  if (remotes.some((name) => name !== remote && base.base.startsWith(`${name}/`))) {
    throw new Error(
      `Several remotes share the tracking ref "${base.ref}". Choose a different base.`
    )
  }
  const info = await probeLocalExactCommitRef(repoPath, base.ref, gitOptions)
  if (info.status === 'present') {
    return base
  }
  if (info.status === 'absent') {
    if (!(await refresh(base)).ok) {
      return null
    }
    if ((await probeLocalExactCommitRef(repoPath, base.ref, gitOptions)).status === 'present') {
      return base
    }
  }
  throw new Error(`Could not verify base ref "${base.ref}". Check your repository and try again.`)
}
