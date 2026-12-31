import { parseGitHubIssueOrPRLink } from '#shared/github/repositories/links'
import { githubRepoIdentityKey } from '#shared/github/repositories/repository-identity-key'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { Repo } from '#shared/repository/repo-types'

/** What a typed `#5` could mean in a project group, for the user to pick from. */
export type GitHubNumberChoice = {
  query: string
  /** The group's repos at the time, so another group's list never offers these. */
  repoIds: string
  number: number
  items: GitHubWorkItem[]
  uncheckedRepoNames: string[]
}

/** Stops Create while the name field asks which item the number means. */
export class GitHubNumberChoiceNeeded extends Error {}

/** The repository an item's URL names; an item without a usable URL has none. */
export function githubItemRepositoryName(item: Pick<GitHubWorkItem, 'url'>): string | null {
  const link = parseGitHubIssueOrPRLink(item.url)
  return link ? `${link.slug.owner}/${link.slug.repo}` : null
}

function itemKey(item: GitHubWorkItem): string {
  const link = parseGitHubIssueOrPRLink(item.url)
  return link ? `${githubRepoIdentityKey(link.slug)}#${link.number}` : item.url
}

/** Whether the host said the repo has no GitHub it knows, so there is nothing left unchecked. */
export function hasNoGitHubToAsk(error: unknown): boolean {
  return error instanceof Error && error.message.includes('GitHub lookup failed: not_github')
}

/** One entry per issue or PR, latest first, and the repos that could still hide another one. */
export function readGroupGitHubLookups(
  repos: readonly Repo[],
  lookups: readonly PromiseSettledResult<GitHubWorkItem | null>[]
): { items: GitHubWorkItem[]; uncheckedRepos: Repo[] } {
  const items = new Map<string, GitHubWorkItem>()
  const checkedRemotes = new Set<string>()
  for (const [index, lookup] of lookups.entries()) {
    if (lookup.status === 'rejected') {
      continue
    }
    const remote = repos[index].gitRemoteIdentity?.canonicalKey
    if (remote) {
      checkedRemotes.add(remote)
    }
    if (lookup.value && !items.has(itemKey(lookup.value))) {
      items.set(itemKey(lookup.value), lookup.value)
    }
  }
  return {
    items: [...items.values()].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)),
    uncheckedRepos: repos.filter(
      (repo, index) =>
        lookups[index].status === 'rejected' &&
        !checkedRemotes.has(repo.gitRemoteIdentity?.canonicalKey ?? '')
    )
  }
}
