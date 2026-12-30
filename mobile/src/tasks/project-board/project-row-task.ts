import {
  createGitHubTask,
  projectRowGitHubRepository,
  projectRowType
} from '../item-detail/mobile-tasks-item-mapping'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import type { GitHubProjectRow } from '../mobile-tasks-view-state-types'
import type { ProjectBoardRepositories } from './use-project-board-repositories'

export type ProjectRowTask = Extract<TaskItem, { provider: 'github' }>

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
