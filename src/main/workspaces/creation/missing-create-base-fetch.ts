import type { Repo } from '../../../shared/repository/repo-types'
import { isSafeGitRefName } from '../../../shared/git/status/git-status-upstream-ref'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { isFullGitObjectId } from '../../git/refs/resolution/commit-object-ref'
import type { LocalGitExecOptions } from '../../git/refs/resolution/repo-default-base-ref'
import { listCachedRemoteNames } from '../../git/remotes/remote-name-listing'
import { hasWorktreeBaseCommitRef } from '../../git/worktrees/creation/worktree-base-ref-probe'
import { canNameRemoteBranch } from '../../runtime/repositories/remote-tracking-base-resolution'
import {
  REMOTE_FETCH_TIMEOUT_MS,
  type RuntimeRemoteFetchController
} from '../../runtime/repositories/runtime-remote-fetch-controller'

export type MissingCreateBaseFetches = Pick<
  RuntimeRemoteFetchController,
  'getOrStartRemoteFetch' | 'getOrStartRemoteTrackingBaseRefresh' | 'resolveRemoteTrackingBase'
>

/** The exact tag a base can mean; null for revision expressions and other full refs. */
function tagRefForBase(base: string): string | null {
  if (canNameRemoteBranch(base)) {
    return `refs/tags/${base}`
  }
  return base.startsWith('refs/tags/') && isSafeGitRefName(base) ? base : null
}

/** Fetches origin, then a commit id or tag that only the recorded remote has. When that is the only remote, its branch of the same name wins. */
export async function fetchMissingCreateBase(
  repo: Pick<Repo, 'path' | 'gitRemoteIdentity'>,
  baseBranch: string,
  fetches: MissingCreateBaseFetches,
  options: LocalGitExecOptions = {}
): Promise<void> {
  const originFetch = await fetches.getOrStartRemoteFetch(repo.path, 'origin', options)
  const recorded = repo.gitRemoteIdentity?.remoteName ?? 'origin'
  if (recorded === 'origin') {
    return
  }
  for (const ref of [
    baseBranch,
    `refs/remotes/origin/${baseBranch}`,
    `refs/remotes/${recorded}/${baseBranch}`
  ]) {
    if (await hasWorktreeBaseCommitRef(repo.path, ref, options)) {
      return
    }
  }
  if (isFullGitObjectId(baseBranch)) {
    await fetches.getOrStartRemoteFetch(repo.path, recorded, options)
    return
  }
  const tagRef = tagRefForBase(baseBranch)
  if (!tagRef) {
    return
  }
  const runNetworkGit = (args: string[]) =>
    gitExecFileAsync(args, {
      cwd: repo.path,
      ...options,
      useConfiguredSshCommandForNetwork: true,
      timeout: REMOTE_FETCH_TIMEOUT_MS,
      admissionSignal: AbortSignal.timeout(REMOTE_FETCH_TIMEOUT_MS)
    })
  const remotes = await listCachedRemoteNames(repo.path, null, options)
  try {
    if (remotes?.length === 1 && remotes[0] === recorded) {
      if (tagRef !== baseBranch) {
        const branch = await fetches.resolveRemoteTrackingBase(
          repo.path,
          `${recorded}/${baseBranch}`,
          options
        )
        // Base resolution prefers a tag, so take one only when no branch has this name.
        const refresh =
          branch && (await fetches.getOrStartRemoteTrackingBaseRefresh(repo.path, branch, options))
        if (!refresh || refresh.ok || refresh.errorKind !== 'missing_remote_ref') {
          return
        }
      }
    } else {
      if (!originFetch.ok && originFetch.errorKind !== 'missing_remote_ref') {
        return
      }
      // A narrow refspec or a cached fetch can miss origin's branch or tag of this name.
      const originRefs = tagRef === baseBranch ? [tagRef] : [`refs/heads/${baseBranch}`, tagRef]
      const { stdout } = await runNetworkGit(['ls-remote', '--', 'origin', ...originRefs])
      if (stdout.trim()) {
        return
      }
    }
    // Other tags here may differ from origin's, so take only this one.
    await runNetworkGit([
      'fetch',
      '--no-tags',
      '--no-recurse-submodules',
      '--',
      recorded,
      `${tagRef}:${tagRef}`
    ])
  } catch (error) {
    console.warn(`[fetchMissingCreateBase] ${recorded} tag fetch failed for ${repo.path}:`, error)
  }
}
