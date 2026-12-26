import type { Repo } from '../../../shared/repository/repo-types'
import type { LocalGitExecOptions } from '../../git/refs/resolution/repo-default-base-ref'
import { hasWorktreeBaseCommitRef } from '../../git/worktrees/creation/worktree-base-ref-probe'

/** Fetches origin, then the repo's recorded remote only when origin did not bring the base. */
export async function fetchMissingCreateBase(
  repo: Pick<Repo, 'path' | 'gitRemoteIdentity'>,
  baseBranch: string,
  fetches: {
    fetchRemoteWithCache: (
      repoPath: string,
      remote: string,
      options?: LocalGitExecOptions
    ) => Promise<void>
  },
  options: LocalGitExecOptions = {}
): Promise<void> {
  await fetches.fetchRemoteWithCache(repo.path, 'origin', options)
  const recorded = repo.gitRemoteIdentity?.remoteName ?? 'origin'
  if (recorded === 'origin') {
    return
  }
  for (const ref of [baseBranch, `refs/remotes/origin/${baseBranch}`]) {
    if (await hasWorktreeBaseCommitRef(repo.path, ref, options)) {
      return
    }
  }
  await fetches.fetchRemoteWithCache(repo.path, recorded, options)
}
