import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { getPublicForgeProviderForHost } from '#shared/git/remotes/public-forge-host'
import { parseGitHubIssueOrPRLink } from '#shared/github/repositories/links'
import { githubRepoIdentityKey } from '#shared/github/repositories/repository-identity-key'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import { isGitHubBackedRepo } from '#shared/project/host-setup/project-host-setup-projection'
import type { Repo } from '#shared/repository/repo-types'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import {
  getGitHubRuntimeRepoId,
  getGitHubSourceRuntimeTarget
} from './github-source-runtime-context'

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

/** Whether a lookup failed because the repo has no GitHub that its host knows, so asking again can't help. */
export async function hasNoGitHubToAsk(
  error: unknown,
  repo: Repo,
  sourceContext: TaskSourceContext | null
): Promise<boolean> {
  if (isGitHubBackedRepo(repo)) {
    return false
  }
  const remote = repo.gitRemoteIdentity
  const provider = remote && getPublicForgeProviderForHost(remote.canonicalKey.split('/')[0])
  if (remote === null || (provider && provider !== 'github')) {
    return true
  }
  // Offline, a signed-in Enterprise host has no slug either; only the lookup says why.
  if (!(error instanceof Error && error.message.includes('GitHub lookup failed: unknown'))) {
    return false
  }
  const target = getGitHubSourceRuntimeTarget(sourceContext)
  try {
    const slug =
      target.kind === 'environment'
        ? await callRuntimeRpc(
            target,
            'github.repoSlug',
            { repo: getGitHubRuntimeRepoId(sourceContext, repo.id) },
            { timeoutMs: 30_000 }
          )
        : await window.api.gh.repoSlug({ repoPath: repo.path, repoId: repo.id })
    return !slug
  } catch {
    return false
  }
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
