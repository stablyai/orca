import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { normalizeGhAccountBinding } from '#shared/github/accounts/account-binding'
import { githubTaskBinding } from './github-task-observation'
import type {
  GitHubWorkItem,
  GitHubWorkItemDetails
} from '#shared/github/work-items/work-item-types'
import type { Repo } from '#shared/repository/repo-types'
import {
  type TaskSourceContext,
  getTaskSourceCacheScope
} from '#shared/work-items/task-source-context'

import { parseGitHubIssueOrPRLink } from '#shared/github/repositories/links'
import { resolveGitHubItemUrlRepository } from '#shared/github/work-items/work-item-target'
import { githubRepoIdentityKey } from '#shared/github/repositories/repository-identity-key'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { parseHostAuthorityKey } from '#shared/execution-host/host-authority'
import type { AppState } from '@/store/types'
import { getWorkItemRepo } from '../work-item-repo-row'
import { hostRouteForAuthority } from '@/runtime/rpc/targets/runtime-client-target'
import {
  captureHostIdentityFence,
  type HostIdentityFence
} from '@/runtime/rpc/environment-revisions/host-identity-fence'

export function githubTaskIdentity(item: Pick<GitHubWorkItem, 'url'>): string {
  const link = parseGitHubIssueOrPRLink(item.url)
  return link ? `${githubRepoIdentityKey(link.slug)}\0${link.type}:${link.number}` : item.url
}
/** Names one issue across a repository's copies, which can file in different GitHub repositories. */
export function repoIssueKey(item: Pick<GitHubWorkItem, 'repoId' | 'url'>): string {
  return `${item.repoId}\0${githubTaskIdentity(item)}`
}
function githubTaskContent(
  item: Pick<
    GitHubWorkItem,
    'title' | 'state' | 'labels' | 'assignees' | 'author' | 'authorAvatarUrl' | 'updatedAt'
  >
): Partial<GitHubWorkItem> {
  const { title, state, labels, assignees, author, authorAvatarUrl, updatedAt } = item
  return {
    title,
    state,
    labels,
    ...(assignees === undefined ? {} : { assignees }),
    author,
    authorAvatarUrl,
    updatedAt
  }
}
export function addressedGitHubIssueItem(
  item: GitHubWorkItem,
  loaded: GitHubWorkItemDetails['item'] | undefined
): GitHubWorkItem {
  const address = parseGitHubIssueOrPRLink(item.url)
  const returned = loaded && parseGitHubIssueOrPRLink(loaded.url)
  return item.type === 'issue' &&
    loaded?.type === 'issue' &&
    address?.type === 'issue' &&
    returned?.type === 'issue' &&
    address.number === item.number &&
    returned.number === loaded.number &&
    loaded.number === item.number &&
    githubRepoIdentityKey(address.slug) === githubRepoIdentityKey(returned.slug)
    ? { ...item, ...githubTaskContent(loaded) }
    : item
}
function githubTaskSourceKey(source?: TaskSourceContext | null): string {
  return source?.provider === 'github' ? getTaskSourceCacheScope(source) : ''
}
export function githubTaskExecutionIdentity(repo: Repo | undefined): string {
  const authority = repo && parseHostAuthorityKey(getRepoExecutionHostId(repo))
  if (!authority) {
    return ''
  }
  const fence = captureHostIdentityFence(hostRouteForAuthority(authority))
  return JSON.stringify([fence.runtimeConnectionGeneration, fence.sshTargetConnectionGeneration])
}
/** The issue a dialog edits or refreshes, keyed by its account/source binding, never one connection. */
export function captureGitHubTaskTarget(
  get: () => Pick<AppState, 'repos'>,
  item: GitHubWorkItem,
  source: TaskSourceContext
) {
  const repo = getWorkItemRepo(get().repos, {
    repoId: item.repoId,
    repoHostId: item.repoHostId ?? source.hostId
  })
  const ownerRepo = parseGitHubIssueOrPRLink(item.url) && resolveGitHubItemUrlRepository(item)
  if (!repo || !ownerRepo || getRepoExecutionHostId(repo) !== source.hostId) {
    return null
  }
  return {
    item,
    source,
    repo,
    ownerRepo,
    expectedGhAccount: normalizeGhAccountBinding(repo.ghAccount),
    key: `${githubTaskSourceKey(source)}\0${githubTaskBinding(repo)}\0${githubTaskIdentity(item)}`
  }
}
/** Pins a request to the machine and runtime its binding was captured on. */
export function githubTaskRpcOptions(
  readStatuses: () => RuntimeStatuses,
  { route, pairingRevision }: HostIdentityFence
) {
  return {
    expectedEnvironmentPairingRevision: pairingRevision,
    expectedEnvironmentRuntimeId:
      route.target.kind === 'environment'
        ? readStatuses().get(route.target.environmentId)?.status?.runtimeId
        : undefined
  }
}

export type GitHubTaskTarget = NonNullable<ReturnType<typeof captureGitHubTaskTarget>>
