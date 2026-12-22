import type { NotionTask } from '../../../../shared/notion/notion-tasks'
import type { QuiboSprintCounts } from './quibo-shell-types'

export function countSprintTasks(
  tasks: readonly Pick<NotionTask, 'status' | 'bucket'>[]
): QuiboSprintCounts {
  const counts = { total: tasks.length, inProgress: 0, review: 0, notStarted: 0, done: 0 }
  for (const { status, bucket } of tasks) {
    // Name first: Notion has no review group, so review statuses sit inside another one.
    if (status?.toLowerCase().includes('review')) {
      counts.review += 1
    } else if (bucket === 'in_progress') {
      counts.inProgress += 1
    } else if (bucket === 'done') {
      counts.done += 1
    } else {
      counts.notStarted += 1
    }
  }
  return counts
}
