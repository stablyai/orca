import { parseGitHubIssueOrPRLink } from '#shared/github/repositories/links'
import {
  githubRepoIdentityKey,
  isDefaultGitHubHost
} from '#shared/github/repositories/repository-identity-key'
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
  if (!link) {
    return null
  }
  const { host, owner, repo } = link.slug
  return `${isDefaultGitHubHost(host) ? '' : `${host}/`}${owner}/${repo}`
}

function itemKey(item: GitHubWorkItem): string {
  const link = parseGitHubIssueOrPRLink(item.url)
  return link ? `${githubRepoIdentityKey(link.slug)}#${link.number}` : item.url
}

/** Whether the host said the repo has no GitHub it knows, or the issue was deleted. */
export function hasNothingLeftToCheck(error: unknown): boolean {
  return error instanceof Error && /GitHub lookup failed: (?:not_github|gone)\b/.test(error.message)
}

/** Forks of one upstream can still answer differently, each from its own pull requests. */
function onlyRemote(repo: Repo): string | undefined {
  const identity = repo.gitRemoteIdentity
  return identity?.remoteName === 'origin' ? identity.canonicalKey : undefined
}

/** One entry per issue or PR, latest first, and the repos that could still hide another one. */
export function readGroupGitHubLookups(
  repos: readonly Repo[],
  lookups: readonly PromiseSettledResult<GitHubWorkItem | null>[]
): { items: GitHubWorkItem[]; uncheckedRepos: Repo[] } {
  const found: GitHubWorkItem[] = []
  const answeredRemotes = new Set<string | undefined>()
  for (const [index, lookup] of lookups.entries()) {
    // "Not found" can also mean no access from that computer, so only an item speaks for its remote.
    if (lookup.status === 'fulfilled' && lookup.value) {
      found.push(lookup.value)
      answeredRemotes.add(onlyRemote(repos[index]))
    }
  }
  found.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
  const keys = found.map(itemKey)
  return {
    // Two forks can answer with one upstream item, one of them from an older cache.
    items: found.filter((_, index) => keys.indexOf(keys[index]) === index),
    uncheckedRepos: repos.filter((repo, index) => {
      const remote = onlyRemote(repo)
      return lookups[index].status === 'rejected' && !(remote && answeredRemotes.has(remote))
    })
  }
}
