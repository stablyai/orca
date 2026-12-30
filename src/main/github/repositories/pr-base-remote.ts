import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import type { GitHubRepositoryIdentity } from '#shared/github/repositories/repository-identity'
import { githubRepoIdentityKey } from '#shared/github/repositories/repository-identity-key'
import { guardWslUncPathAccess } from '../../wsl/filesystem/wsl-unc-access-gate'
import { getOwnerRepoForRemote, type LocalGitExecOptions } from './github-repository-identity'

// Already known after a PR read; only a reused answer may still have to ask git.
const BASE_REMOTE_WAIT_MS = 250

/** Which of origin and upstream is the PR's repository; null when neither or not known in time. Never asks GitHub. */
export function readPRBaseRemote(
  repoPath: string,
  prRepo: GitHubRepositoryIdentity,
  connectionId: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<string | null> {
  const read = async (): Promise<string | null> => {
    const wanted = githubRepoIdentityKey(prRepo)
    const remoteNames = ['origin', 'upstream']
    const found = await Promise.all(
      remoteNames.map((name) =>
        getOwnerRepoForRemote(repoPath, name, connectionId, localGitOptions)
      )
    )
    return (
      remoteNames.find((_name, i) => {
        const repo = found[i]
        return repo && githubRepoIdentityKey(repo) === wanted
      }) ?? null
    )
  }
  // A stopped distro stays stopped.
  const guarded = guardWslUncPathAccess(repoPath, read, { wslDistro: localGitOptions.wslDistro })
  return withTimeout(guarded, BASE_REMOTE_WAIT_MS, null)
}
