import { sortWorkItemsByRecency } from '#shared/work-items/work-item-order'
import { taskTime } from '../item-detail/mobile-tasks-item-mapping'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import type { TaskListSnapshot } from '../screen-state/task-queries'

/** The read list with the rows it couldn't ask for as the last one had them, so a refusal takes none away. */
export function keepUnreadRows(
  read: TaskListSnapshot,
  kept: TaskListSnapshot | undefined
): TaskListSnapshot {
  const unread = new Set(
    read.unread?.map(({ repoId, type }) => (type ? `${repoId}\n${type}` : repoId))
  )
  const seen = new Set(read.items.map((item) => item.key))
  const missed = <Item extends TaskItem>(items: readonly Item[]) =>
    items.filter(
      (item) =>
        (item.provider === 'github' || item.provider === 'gitlab') &&
        !seen.has(item.key) &&
        (unread.has(item.source.repoId) || unread.has(`${item.source.repoId}\n${item.source.type}`))
    )
  if (!kept || unread.size === 0) {
    return read
  }
  if (!read.github) {
    return {
      ...read,
      items: [...read.items, ...missed(kept.items)].sort(
        (a, b) => taskTime(b.updatedAt) - taskTime(a.updatedAt)
      )
    }
  }
  if (!kept.github) {
    return read
  }
  const { pagination } = read
  // Pages only line up at the width they were read with.
  const keptPages =
    pagination && kept.pagination?.perRepoLimit === pagination.perRepoLimit
      ? Object.entries(kept.pagination.nextPageByRepo).filter(([repoId]) => unread.has(repoId))
      : []
  return {
    ...read,
    items: sortWorkItemsByRecency([...read.items, ...missed(kept.items)], (item) => item.source),
    github: { ...read.github, sources: { ...kept.github.sources, ...read.github.sources } },
    ...(pagination && {
      pagination: {
        ...pagination,
        nextPageByRepo: { ...pagination.nextPageByRepo, ...Object.fromEntries(keptPages) }
      }
    })
  }
}
