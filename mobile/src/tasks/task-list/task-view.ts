import type { GitHubTaskKind } from '../mobile-tasks-view-state-types'

/** The page's tabs; a board is opened from the filter sheet and has no tab. */
export type TasksTab = 'for-you' | 'issues' | 'prs'
export type TasksView = TasksTab | 'board'

/** What Issues and Pull requests list; For you is always what's open. */
export type TaskState = 'open' | 'merged' | 'closed'

/** The GitHub query a tab lists before anything is typed. */
export const taskBaseQuery = (kind: GitHubTaskKind, state: TaskState): string =>
  `${kind === 'prs' ? 'is:pr' : 'is:issue'} is:${state}`
