import { columnForNotionTask } from '../../../../packages/quibo/src/tickets/notion-sync'
import type { NotionTask } from '../../../../shared/notion/notion-tasks'
import type { QuiboSprintCounts } from './quibo-shell-types'

export function countSprintTasks(
  tasks: readonly Pick<NotionTask, 'status' | 'bucket'>[]
): QuiboSprintCounts {
  const counts = { total: tasks.length, inProgress: 0, review: 0, notStarted: 0, done: 0 }
  for (const task of tasks) {
    const column = columnForNotionTask(task)
    if (column === 'review') {
      counts.review += 1
    } else if (column === 'in-progress') {
      counts.inProgress += 1
    } else if (column === 'done') {
      counts.done += 1
    } else {
      counts.notStarted += 1
    }
  }
  return counts
}
