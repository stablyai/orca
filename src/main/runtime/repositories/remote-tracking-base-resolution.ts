import { listCachedRemoteNames } from '../../git/remotes/remote-name-listing'
import type { LocalGitExecOptions } from '../../git/refs/resolution/repo-default-base-ref'
import type { RemoteTrackingBase } from './runtime-remote-fetch-controller'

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
  if (shortBaseBranch.indexOf('/') <= 0 || shortBaseBranch.endsWith('/')) {
    return null
  }
  try {
    const remotes = await listCachedRemoteNames(repoPath, null, {
      ...(gitOptions.wslDistro ? { wslDistro: gitOptions.wslDistro } : {}),
      ...(gitOptions.admissionTier ? { admissionTier: gitOptions.admissionTier } : {})
    })
    if (!remotes) {
      return null
    }
    const remote = remotes
      .filter((candidate) => shortBaseBranch.startsWith(`${candidate}/`))
      .sort((a, b) => b.length - a.length)[0]
    if (!remote) {
      return null
    }
    const branch = shortBaseBranch.slice(remote.length + 1)
    return branch
      ? { remote, branch, ref: `refs/remotes/${remote}/${branch}`, base: `${remote}/${branch}` }
      : null
  } catch {
    return null
  }
}
