export type NormalizedStatusCategory =
  | 'todo'
  | 'in_progress'
  | 'in_review'
  | 'done'
  | 'cancelled'
  | 'other'

export type TaskViewTab = 'mine' | 'sprint' | 'open' | 'all'

export type TaskSortColumn = 'title' | 'priority' | 'assignee' | 'edited'

export type TaskSortDirection = 'asc' | 'desc'

export type NormalizedTaskItem = {
  id: string
  source: 'notion' | 'github' | 'jira' | 'linear' | 'native'
  title: string
  url: string
  status: string | null
  category: NormalizedStatusCategory
  priority: string | null
  assignees: string[]
  /** Known to be the person's own, also when no assignee has a name. */
  mine?: boolean
  editedAt: string | null
  inSprint?: boolean
}

export type TaskStatusChip = {
  key: string
  label: string
  category: NormalizedStatusCategory | 'all'
  count: number
}

export type TaskStatusGroup = {
  status: string
  category: NormalizedStatusCategory
  items: NormalizedTaskItem[]
}

export type TaskPreviewLink = {
  label: string
  url: string
}

export type TaskPreviewData =
  | { state: 'idle' }
  | { state: 'loading'; task: NormalizedTaskItem }
  | { state: 'error'; task: NormalizedTaskItem; error: string }
  | {
      state: 'ready'
      task: NormalizedTaskItem
      markdown: string
      truncated?: boolean
    }
