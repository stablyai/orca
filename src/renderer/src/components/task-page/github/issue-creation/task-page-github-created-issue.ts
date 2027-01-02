import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { GitHubAssignableUser } from '#shared/github/pull-requests/pull-request-types'

/**
 * Row shape the search list will show for an issue this client just created (#98799).
 * Why both stamps: the shared cross-repo recency order falls back to number order for the
 * whole page if any row lacks createdAt, which would bury the created row instead of topping it.
 */
export function buildTaskPageGitHubCreatedIssueStub(args: {
  number: number
  repoId: string
  repoHostId: ExecutionHostId
  title: string
  url: string
  labels: string[]
  assignees: GitHubAssignableUser[]
}): GitHubWorkItem {
  const now = new Date().toISOString()
  return {
    id: `issue:${String(args.number)}`,
    repoId: args.repoId,
    repoHostId: args.repoHostId,
    type: 'issue',
    number: args.number,
    title: args.title,
    state: 'open',
    url: args.url,
    labels: args.labels,
    assignees: args.assignees,
    updatedAt: now,
    createdAt: now,
    author: null
  }
}
