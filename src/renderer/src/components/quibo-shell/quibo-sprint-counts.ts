import { isOpenCategory } from '../task-page/split-list/task-split-list-model'
import type { NormalizedTaskItem } from '../task-page/split-list/types'
import type { QuiboSprintCounts } from './quibo-shell-types'

/** Counts the items of the Tasks screen by its own rules. Cancelled ones are in no row, so not in the total. */
export function countSprintTasks(
  items: readonly Pick<NormalizedTaskItem, 'category' | 'source'>[]
): QuiboSprintCounts {
  const counts = { inProgress: 0, review: 0, notStarted: 0, done: 0 }
  for (const { category } of items) {
    if (category === 'done') {
      counts.done += 1
    } else if (isOpenCategory(category)) {
      if (category === 'in_review') {
        counts.review += 1
      } else if (category === 'in_progress') {
        counts.inProgress += 1
      } else {
        counts.notStarted += 1
      }
    }
  }
  const open = counts.inProgress + counts.review + counts.notStarted
  return {
    ...counts,
    open,
    total: open + counts.done,
    fromNotion: items.some(({ source }) => source === 'notion'),
    fromEngine: items.some(({ source }) => source === 'native')
  }
}
