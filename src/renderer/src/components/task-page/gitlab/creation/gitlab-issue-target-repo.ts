import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { GitLabWorkItem } from '../../../../../../shared/gitlab/gitlab-types'
import {
  getRepoHostIdentity,
  type HostScopedRepoKey
} from '../../../../../../shared/repository/repo-host-identity'
import type { Repo } from '../../../../../../shared/repository/repo-types'

// Host-scoped: same-id twins on different hosts must not collapse onto the first registration.
export function pickGitLabIssueTargetRepo(
  selectedRepos: readonly Repo[],
  gitlabItems: readonly Pick<GitLabWorkItem, 'repoId' | 'repoHostId'>[],
  chosenKey: HostScopedRepoKey | null
): Repo | null {
  // Why: mixed selections can include GitHub repos; prefer one whose own host listed GitLab rows.
  return (
    selectedRepos.find((r) => getRepoHostIdentity(r) === chosenKey) ??
    selectedRepos.find((r) =>
      gitlabItems.some(
        (item) => item.repoId === r.id && item.repoHostId === getRepoExecutionHostId(r)
      )
    ) ??
    selectedRepos[0] ??
    null
  )
}
