import type { NotionTask } from '../../../../../shared/notion/notion-tasks'
import { normalizeStatusCategory } from '../split-list/task-split-list-model'
import type { NormalizedTaskItem } from '../split-list/types'

export function notionTaskToNormalized(task: NotionTask): NormalizedTaskItem {
  return {
    id: task.id,
    source: 'notion',
    title: task.title,
    url: task.url,
    status: task.status,
    category: normalizeStatusCategory(task.bucket, task.status),
    priority: task.priority,
    assignees: task.assignees,
    mine: task.mine,
    editedAt: task.lastEditedTime
  }
}
