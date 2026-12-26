import type { TaskItem } from '../mobile-tasks-project-workspace-types'

/** Linear's scale: 1 Urgent, 2 High, 3 Medium, 4 Low. */
export type TaskPriority = 1 | 2 | 3 | 4

// Jira teams can rename their levels, so only the names that plainly say one count.
const JIRA_PRIORITIES = new Map<string, TaskPriority>([
  ['urgent', 1],
  ['highest', 1],
  ['high', 2],
  ['medium', 3],
  ['low', 4],
  ['lowest', 4]
])

/** How pressing a task is, where its source says; null for none set. GitHub and GitLab have no such field. */
export function taskPriority(item: TaskItem): TaskPriority | null {
  if (item.provider === 'linear') {
    const { priority } = item.source
    return priority === 1 || priority === 2 || priority === 3 || priority === 4 ? priority : null
  }
  return item.provider === 'jira'
    ? (JIRA_PRIORITIES.get(item.source.priority?.name.trim().toLowerCase() ?? '') ?? null)
    : null
}
