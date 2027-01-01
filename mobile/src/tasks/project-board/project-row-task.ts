import { githubProjectHost } from '#shared/github/projects/project-identity'
import { githubRepoIdentityKey } from '#shared/github/repositories/repository-identity-key'
import { resolveGitHubWorkItemTarget } from '#shared/github/work-items/work-item-target'
import {
  createGitHubTask,
  projectRowGitHubRepository,
  projectRowType,
  type HostedItemState
} from '../item-detail/mobile-tasks-item-mapping'
import type { ActionableTaskItem, TaskItem } from '../mobile-tasks-project-workspace-types'
import type { GitHubProjectRow, GitHubProjectTable } from '../mobile-tasks-view-state-types'
import type { ProjectBoardRepositories } from './use-project-board-repositories'

type ProjectRowTask = Extract<TaskItem, { provider: 'github' }>

/** The issue or pull request on a board row; null for a draft, which is only a card. */
function projectRowTask(
  row: GitHubProjectRow,
  repo: ReturnType<ProjectBoardRepositories['findProjectRowRepo']>,
  githubHost: string
): ProjectRowTask | null {
  const type = projectRowType(row)
  const { content } = row
  const prRepo = projectRowGitHubRepository(row, githubHost)
  if (!type || !repo || !prRepo || !content.number || !content.url) {
    return null
  }
  const state = content.state?.toUpperCase()
  const task = createGitHubTask(repo, {
    id: `${type}:${content.number}`,
    type,
    number: content.number,
    title: content.title,
    state:
      state === 'MERGED'
        ? 'merged'
        : state === 'CLOSED'
          ? 'closed'
          : content.isDraft
            ? 'draft'
            : 'open',
    url: content.url,
    prRepo,
    labels: content.labels.map((label) => label.name),
    // The board dates its card, which can be newer than the issue: that must not outrank reading it.
    updatedAt: '',
    author: null
  })
  return { ...task, updatedAt: row.updatedAt }
}

export function projectRowTasks(
  rows: readonly GitHubProjectRow[],
  board: Pick<ProjectBoardRepositories, 'activeGitHubProjectHost' | 'findProjectRowRepo'>
): ReadonlyMap<string, ProjectRowTask> {
  const repos = new Map<string | null, ReturnType<typeof board.findProjectRowRepo>>()
  const tasks = new Map<string, ProjectRowTask>()
  for (const row of rows) {
    const { repository } = row.content
    const repo = repos.has(repository) ? repos.get(repository)! : board.findProjectRowRepo(row)
    repos.set(repository, repo)
    const task = projectRowTask(row, repo, board.activeGitHubProjectHost)
    if (task) {
      tasks.set(row.id, task)
    }
  }
  return tasks
}

/** The table once `item` is in `state`, for the rows that draw it. */
export function withProjectItemState(
  table: GitHubProjectTable,
  item: ActionableTaskItem,
  state: HostedItemState
): GitHubProjectTable {
  const target = item.provider === 'github' ? resolveGitHubWorkItemTarget(item.source) : null
  if (!target) {
    return table
  }
  const host = githubProjectHost(table.project.host)
  const repoKey = githubRepoIdentityKey(target.repository)
  const isItem = (row: GitHubProjectRow) => {
    const repository = projectRowGitHubRepository(row, host)
    return (
      row.content.number === target.number &&
      projectRowType(row) === target.type &&
      repository !== null &&
      githubRepoIdentityKey(repository) === repoKey
    )
  }
  return {
    ...table,
    rows: table.rows.map((row) =>
      isItem(row) ? { ...row, content: { ...row.content, state: state.toUpperCase() } } : row
    )
  }
}
