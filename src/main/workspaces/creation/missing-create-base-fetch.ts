import type { Repo } from '../../../shared/repository/repo-types'
import type { LocalGitExecOptions } from '../../git/refs/resolution/repo-default-base-ref'
import { listCachedRemoteNames } from '../../git/remotes/remote-name-listing'
import { hasWorktreeBaseCommitRef } from '../../git/worktrees/creation/worktree-base-ref-probe'
import {
  canNameRemoteBranch,
  trackingBaseOn
} from '../../runtime/repositories/remote-tracking-base-resolution'
import type { RuntimeRemoteFetchController } from '../../runtime/repositories/runtime-remote-fetch-controller'

export type MissingCreateBaseFetches = Pick<
  RuntimeRemoteFetchController,
  'getOrStartRemoteFetch' | 'getOrStartRemoteTrackingBaseRefresh'
>

/** Fetches origin, then the repo's recorded remote only when origin does not have the base. */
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
  for (const ref of [baseBranch, `refs/remotes/origin/${baseBranch}`]) {
    if (await hasWorktreeBaseCommitRef(repo.path, ref, options)) {
      return
    }
  }
  if (canNameRemoteBranch(baseBranch)) {
    // A narrow refspec or a cached fetch can miss origin's branch; a same-named tag must not replace it.
    const refresh =
      originFetch.ok || originFetch.errorKind === 'missing_remote_ref'
        ? await fetches.getOrStartRemoteTrackingBaseRefresh(
            repo.path,
            trackingBaseOn('origin', baseBranch),
            options
          )
        : originFetch
    if (refresh.ok) {
      return
    }
    if (refresh.errorKind !== 'missing_remote_ref') {
      // An unreachable origin may still have the branch; a repo whose only remote is the recorded one has no origin.
      const remotes = await listCachedRemoteNames(repo.path, null, options)
      if (remotes?.length !== 1 || remotes[0] !== recorded) {
        return
      }
    }
  }
  await fetches.getOrStartRemoteFetch(repo.path, recorded, options)
}
