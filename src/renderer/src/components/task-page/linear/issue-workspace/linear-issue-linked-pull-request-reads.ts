import type { ItemDialogTab } from '@/components/github/github-work-item-identity'
import { createHoverPreviewCache } from '@/components/native-chat/links/previews/native-chat-hover-preview-cache'
import { githubLinkPreviewKey } from '@/components/native-chat/links/previews/native-chat-github-link-preview'
import { lookupGitHubWorkItemByOwnerRepoForSource } from '@/lib/work-items/github/github-work-item-source-lookup'
import { getTaskPageRepoSourceContext } from '@/lib/work-items/task-repo-source-context'
import { useAppStore } from '@/store'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { GitHubIssueOrPRLink } from '../../../../../../shared/github/repositories/links'
import { isDefaultGitHubHost } from '../../../../../../shared/github/repositories/repository-identity-key'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import type { LinearIssueLinkedPullRequest } from '../../../../../../shared/linear/issue-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'

// Reopening an issue within a minute reuses the answer instead of asking GitHub again.
const linkedPullRequestReads = createHoverPreviewCache<GitHubWorkItem>({
  freshMs: 60_000,
  maxEntries: 100
})

/** Repo ids repeat across hosts and each host reads with its own GitHub sign-in, so both name a read. */
export function linkedPullRequestReadKey(repo: Repo, link: GitHubIssueOrPRLink): string {
  return githubLinkPreviewKey(repo, link)
}

export function readCachedLinkedPullRequest(
  repo: Repo,
  link: GitHubIssueOrPRLink
): GitHubWorkItem | null {
  return linkedPullRequestReads.read(linkedPullRequestReadKey(repo, link))
}

/** The PR list's whole-PR read: state plus the checks summary, on the host that owns the repo. */
export function loadLinkedPullRequest(
  repo: Repo,
  link: GitHubIssueOrPRLink
): Promise<GitHubWorkItem | null> {
  return linkedPullRequestReads.load(linkedPullRequestReadKey(repo, link), async () => {
    const item = await lookupGitHubWorkItemByOwnerRepoForSource({
      repoPath: repo.path,
      repoId: repo.id,
      sourceContext: getTaskPageRepoSourceContext(repo, 'github'),
      owner: link.slug.owner,
      repo: link.slug.repo,
      ...(link.slug.host ? { host: link.slug.host } : {}),
      number: link.number,
      type: 'pr'
    })
    return item && { ...item, repoHostId: getRepoExecutionHostId(repo) }
  })
}

export function openLinkedPullRequestInOrca(
  repo: Repo,
  link: GitHubIssueOrPRLink,
  pullRequest: LinearIssueLinkedPullRequest,
  item: GitHubWorkItem | null,
  initialTab: ItemDialogTab = 'conversation'
): void {
  // Before GitHub answers, open from what Linear knows; the PR page loads the rest.
  const workItem: GitHubWorkItem = item ?? {
    id: `pr:${link.number}`,
    type: 'pr',
    number: link.number,
    title: pullRequest.title,
    state: 'open',
    url: pullRequest.url,
    labels: [],
    updatedAt: new Date().toISOString(),
    author: null,
    prRepo: {
      owner: link.slug.owner,
      repo: link.slug.repo,
      ...(isDefaultGitHubHost(link.slug.host) ? {} : { host: link.slug.host })
    },
    repoId: repo.id,
    repoHostId: getRepoExecutionHostId(repo)
  }
  useAppStore.getState().openTaskPage(
    {
      taskSource: 'github',
      preselectedRepoId: repo.id,
      openGitHubWorkItem: workItem,
      openGitHubSourceContext: getTaskPageRepoSourceContext(repo, 'github'),
      openGitHubInitialTab: initialTab
    },
    { recordTasksInteraction: false }
  )
}
