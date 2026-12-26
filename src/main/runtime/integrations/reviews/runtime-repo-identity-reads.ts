import type { Repo } from '../../../../shared/repository/repo-types'
import type { GitHubRepositoryIdentity } from '../../../../shared/github/repositories/repository-identity'
import { getRepoSlug, getRepoUpstream } from '../../../github/client/fetch/repo-slug-upstream'
import { getStoredRepoExecutionHostId } from '../../../workspaces/execution-host/repo-execution-host'
import { hostedReviewSshConnectionId } from '../../../source-control/hosted-review-execution-host'
import type { HostedReviewExecutionOptions } from '../../../source-control/hosted-review-git-options'
import { readGitHubRepoPathUnlessWslStopped } from '../../../github/repositories/github-repo-routing'

export type RepoIdentityReadOptions = { wakeWslDistro?: boolean }

/** `wakeWslDistro`: the user's own pick (a Settings avatar); a client's slug lookup is passive. */
export function readRuntimeRepoIdentity(
  kind: 'slug' | 'upstream',
  repo: Repo,
  deps: { getExecutionOptions: (repo: Repo) => HostedReviewExecutionOptions | undefined },
  { wakeWslDistro }: RepoIdentityReadOptions = {}
): Promise<GitHubRepositoryIdentity | null> {
  const options = deps.getExecutionOptions(repo)
  const read = kind === 'slug' ? getRepoSlug : getRepoUpstream
  const connectionId = hostedReviewSshConnectionId(getStoredRepoExecutionHostId(repo))
  return readGitHubRepoPathUnlessWslStopped(
    repo.path,
    options?.localGitExecOptions?.wslDistro,
    () => read(repo.path, connectionId, options),
    wakeWslDistro === true ? { wake: true } : { retryStartsIt: false }
  )
}
