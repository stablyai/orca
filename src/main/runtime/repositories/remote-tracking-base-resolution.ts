import { isSafeGitRefName } from '../../../shared/git/status/git-status-upstream-ref'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { withRepositoryGitCause } from '../../git/repository-git-cause'
import {
  gitExecOptions,
  type LocalGitExecOptions
} from '../../git/refs/resolution/repo-default-base-ref'
import {
  readSignedCachedRemoteNames,
  rememberSignedRemoteNames
} from '../../git/remotes/remote-name-listing'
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
      let executedBinary: string | undefined
      const { stdout } = await withRepositoryGitCause(
        repoPath,
        gitOptions,
        { family: 'refs', reason: 'remote-probe', cache: 'miss' },
        () =>
          gitExecFileAsync(['remote'], {
            ...gitExecOptions(repoPath, gitOptions),
            observeResolvedBinary: (binary) => {
              executedBinary = binary
            }
          })
      )
      remotes = stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
      await rememberSignedRemoteNames(
        repoPath,
        remotes,
        configSignature,
        listingOptions,
        executedBinary
      )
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
