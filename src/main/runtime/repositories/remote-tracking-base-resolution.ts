import { isSafeGitRefName } from '../../../shared/git/status/git-status-upstream-ref'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { withRepositoryGitCause } from '../../git/repository-git-cause'
import { canQueryRemoteBranchName } from '../../git/refs/resolution/branch-conflict-ref-probes'
import { isFullGitObjectId } from '../../git/refs/resolution/commit-object-ref'
import { probeExactRefsViaForEachRef } from '../../git/refs/resolution/exact-ref-probe'
import {
  gitExecOptions,
  type LocalGitExecOptions
} from '../../git/refs/resolution/repo-default-base-ref'
import {
  listCachedRemoteNames,
  readSignedCachedRemoteNames,
  rememberSignedRemoteNames
} from '../../git/remotes/remote-name-listing'
import { resolveWorktreeBaseCommitOid } from '../../git/worktrees/creation/worktree-base-ref-probe'
import type { RemoteFetchResult, RemoteTrackingBase } from './runtime-remote-fetch-controller'

function trackingBaseOn(remote: string, branch: string): RemoteTrackingBase {
  return { remote, branch, ref: `refs/remotes/${remote}/${branch}`, base: `${remote}/${branch}` }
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
    const listingOptions = {
      ...(gitOptions.wslDistro ? { wslDistro: gitOptions.wslDistro } : {}),
      ...(gitOptions.admissionTier ? { admissionTier: gitOptions.admissionTier } : {})
    }
    const { remotes: cached, configSignature } = await readSignedCachedRemoteNames(
      repoPath,
      listingOptions
    )
    let remotes: string[]
    if (cached !== null) {
      remotes = cached
    } else {
      if (gitOptions.canStart && !gitOptions.canStart()) {
        return null
      }
      const { stdout } = await withRepositoryGitCause(
        repoPath,
        gitOptions,
        { family: 'refs', reason: 'remote-probe', cache: 'miss' },
        () => gitExecFileAsync(['remote'], gitExecOptions(repoPath, gitOptions))
      )
      remotes = stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
      await rememberSignedRemoteNames(repoPath, remotes, configSignature, listingOptions)
    }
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

/** The remote branch meant by a bare name this clone has no branch, tag or commit for. */
export async function resolveRemoteOnlyBase(
  repoPath: string,
  branch: string,
  gitOptions: LocalGitExecOptions,
  refresh: (base: RemoteTrackingBase) => Promise<RemoteFetchResult>
): Promise<RemoteTrackingBase | null> {
  if (
    branch.startsWith('refs/') ||
    isFullGitObjectId(branch) ||
    !canQueryRemoteBranchName(branch) ||
    (await resolveWorktreeBaseCommitOid(repoPath, branch, gitOptions)) !== null
  ) {
    return null
  }
  const remotes = (await listCachedRemoteNames(repoPath, null, gitOptions)) ?? []
  const candidates = remotes.map((remote) => trackingBaseOn(remote, branch))
  const { presentRefs } = await probeExactRefsViaForEachRef(
    (args) => gitExecFileAsync(args, gitExecOptions(repoPath, gitOptions)),
    candidates.map(({ ref }) => ref)
  )
  const origin = candidates.find(({ remote }) => remote === 'origin')
  // Pushed since the last fetch, or outside a single-branch clone's refspec.
  if (origin && (presentRefs.includes(origin.ref) || (await refresh(origin)).ok)) {
    return origin
  }
  const present = candidates.filter(({ ref }) => presentRefs.includes(ref))
  if (present.length > 1) {
    const names = present.map(({ base }) => base).join(', ')
    throw new Error(`Base branch "${branch}" is on several remotes. Use one of: ${names}.`)
  }
  return present[0] ?? null
}
