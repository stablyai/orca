import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { GitHubAssignableUser } from '#shared/github/pull-requests/pull-request-types'
import type { GitHubCreateIssueFields } from '#shared/work-items/issue-mutation-types'

/**
 * Row shape the search list will show for an issue this client just created (#98799).
 * Why both stamps: the shared cross-repo recency order falls back to number order for the
 * whole page if any row lacks createdAt, which would bury the created row instead of topping it.
 * Labels and assignees GitHub left off are removed, so filters never match on them.
 */
export function buildTaskPageGitHubCreatedIssueStub(args: {
  number: number
  repoId: string
  title: string
  url: string
  labels: string[]
  assignees: GitHubAssignableUser[]
  notApplied: GitHubCreateIssueFields | undefined
}): GitHubWorkItem {
  const now = new Date().toISOString()
  return {
    id: `issue:${String(args.number)}`,
    repoId: args.repoId,
    type: 'issue',
    number: args.number,
    title: args.title,
    state: 'open',
    url: args.url,
    labels: args.labels.filter((label) => !args.notApplied?.labels?.includes(label)),
    assignees: args.assignees.filter(({ login }) => !args.notApplied?.assignees?.includes(login)),
    updatedAt: now,
    createdAt: now,
    author: null
  }
}
