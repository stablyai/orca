import { githubProjectHost } from '../../../../../shared/github/projects/project-identity'
import type { GitHubProjectRow } from '../../../../../shared/github/projects/project-types'
import { extractGitHubLabelData } from '../../../../../shared/github/work-items/label-colors'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { RepoHostTarget } from '../../../../../shared/repository/repo-host-identity'

export function buildProjectWorkItem(
  row: GitHubProjectRow,
  ownerRepo: RepoHostTarget,
  host?: string
): GitHubWorkItem | null {
  if (row.itemType !== 'ISSUE' && row.itemType !== 'PULL_REQUEST') {
    return null
  }
  if (row.content.number == null || !row.content.url) {
    return null
  }
  const [owner, repo] = row.content.repository?.split('/') ?? []
  // Preserve host-bearing repo identity before hydration so early mutations reach the row’s host.
  const prRepo = owner && repo ? { owner, repo, host: githubProjectHost(host) } : undefined
  return {
    id: `${row.itemType === 'PULL_REQUEST' ? 'pr' : 'issue'}:${row.content.number}`,
    type: row.itemType === 'PULL_REQUEST' ? 'pr' : 'issue',
    number: row.content.number,
    title: row.content.title,
    state:
      row.content.state === 'MERGED'
        ? 'merged'
        : row.content.state === 'CLOSED'
          ? 'closed'
          : row.content.isDraft
            ? 'draft'
            : 'open',
    url: row.content.url,
    ...extractGitHubLabelData(row.content.labels),
    updatedAt: row.updatedAt,
    author: null,
    assignees: row.content.assignees.map((user) => ({
      login: user.login,
      name: user.name,
      avatarUrl: user.avatarUrl ?? ''
    })),
    repoId: ownerRepo.id,
    // Why: the slug matched this row; a twin id must not resolve the item to the other host's row.
    repoHostId: getRepoExecutionHostId(ownerRepo),
    prRepo
  }
}
