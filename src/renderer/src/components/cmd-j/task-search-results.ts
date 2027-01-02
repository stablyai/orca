import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { GitLabWorkItem } from '#shared/gitlab/gitlab-types'
import { compareNumericLocaleText } from '#shared/i18n/locale-text-collators'
import type { JiraIssue } from '#shared/jira/jira-types'
import type { LinearIssue } from '#shared/linear/issue-types'
import {
  getTaskSourceCacheScope,
  type TaskSourceContext
} from '#shared/work-items/task-source-context'
import { parseCmdJTaskSourceUrl } from '@/lib/workspace/search/worktrees/worktree-palette-task-url-match'
import { isWorktreePaletteQueryTooLarge } from '#shared/palette-match/worktree-palette-query-bounds'

export type CmdJTask =
  | { provider: 'linear'; issue: LinearIssue }
  | { provider: 'jira'; issue: JiraIssue }
  | { provider: 'github'; issue: GitHubWorkItem }
  | { provider: 'gitlab'; issue: GitLabWorkItem }

export type CmdJTaskSearchResult = {
  id: string
  task: CmdJTask
  title: string
  identifier: string
  status: string
  sourceContext: TaskSourceContext
  initialRepoId: string | null
  hostLabel: string
  /** The repo a repo-backed result was read in; absent for account sources (Linear, Jira). */
  repoPath?: string
  /** The query is this issue's number, so the result ranks first and is never cut. */
  matchesIssueNumber?: boolean
}

export function isCmdJTaskSearchQuery(query: string): boolean {
  const text = query.trim()
  return (
    text.length >= 2 &&
    !isWorktreePaletteQueryTooLarge(text) &&
    !/^\w+:\/\//.test(text) &&
    !parseCmdJTaskSourceUrl(text)
  )
}

export function makeCmdJTaskSearchResult(
  task: CmdJTask,
  sourceContext: TaskSourceContext,
  initialRepoId: string | null,
  hostLabel: string,
  repoPath?: string
): CmdJTaskSearchResult {
  const identifier =
    task.provider === 'linear'
      ? task.issue.identifier
      : task.provider === 'jira'
        ? task.issue.key
        : `#${task.issue.number}`
  const status =
    task.provider === 'linear'
      ? task.issue.state.name
      : task.provider === 'jira'
        ? task.issue.status.name
        : task.issue.state
  return {
    id: `task:${getTaskSourceCacheScope(sourceContext)}:${task.issue.url}`,
    task,
    title: task.issue.title,
    identifier,
    status,
    sourceContext,
    initialRepoId,
    hostLabel,
    ...(repoPath ? { repoPath } : {}),
    ...(task.provider === 'github' && task.issue.namedBySearch ? { matchesIssueNumber: true } : {})
  }
}

export function mergeCmdJTaskSearchResults(
  groups: readonly (readonly CmdJTaskSearchResult[])[],
  typedQuery: string
): CmdJTaskSearchResult[] {
  const typedKey = typedQuery.toLowerCase()
  const isNamed = (result: CmdJTaskSearchResult): boolean =>
    result.matchesIssueNumber || result.identifier.toLowerCase() === typedKey
  const results = new Map<string, CmdJTaskSearchResult>()
  for (const group of groups) {
    for (const result of group) {
      results.set(result.id, result)
    }
  }
  const sorted = [...results.values()].sort(
    (a, b) =>
      compareNumericLocaleText(a.title, b.title) ||
      a.title.localeCompare(b.title) ||
      a.id.localeCompare(b.id)
  )
  return [...sorted.filter(isNamed), ...sorted.filter((result) => !isNamed(result)).slice(0, 30)]
}
