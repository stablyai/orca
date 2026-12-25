import { githubProjectHost } from '../../../../../shared/github/projects/project-identity'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../../shared/github/repositories/repository-identity'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'

import { resolveGitHubItemUrlRepository } from '../../../../../shared/github/work-items/work-item-target'

/** Project rows may belong to another repo; route mutations by their slug instead of the active workspace. */
export type GitHubWorkItemProjectOrigin = {
  owner: string
  repo: string
  /** GitHub host (e.g. GHES); absent means github.com. */
  host?: string
  number: number
  type: 'issue' | 'pr'
  projectId: string
  projectItemId: string
  cacheKey: string
}

// Pin the GitHub host for every PR mutation so process GH_HOST cannot redirect the item.
export function resolvePullRequestRepo(
  item: Pick<GitHubWorkItem, 'prRepo' | 'url' | 'apiHost'>,
  projectOrigin?: Pick<GitHubWorkItemProjectOrigin, 'owner' | 'repo' | 'host'>
): GitHubOwnerRepo | null {
  const repo =
    item.prRepo ??
    (projectOrigin
      ? {
          owner: projectOrigin.owner,
          repo: projectOrigin.repo,
          host: projectOrigin.host
        }
      : null) ??
    resolveGitHubItemUrlRepository(item)
  return repo ? { ...repo, host: githubProjectHost(repo.host) } : null
}

export type ItemDialogTab = 'conversation' | 'checks' | 'files'

export function normalizeItemDialogTab(
  item: GitHubWorkItem | null,
  tab: ItemDialogTab | undefined
): ItemDialogTab {
  if (item?.type !== 'pr') {
    return 'conversation'
  }
  return tab ?? 'conversation'
}
