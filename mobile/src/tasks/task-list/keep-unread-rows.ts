import { sortWorkItemsByRecency } from '#shared/work-items/work-item-order'
import { taskTime } from '../item-detail/mobile-tasks-item-mapping'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import type { GitHubRepoSources } from '../mobile-tasks-provider-detail-types'
import type { TaskListSnapshot } from '../screen-state/task-queries'

type SourcesByRepo = Readonly<Record<string, GitHubRepoSources>> | undefined

/** Whether a repo's issues or pull requests come from elsewhere now, e.g. its upstream instead of its origin. */
function comesFromElsewhere(
  before: SourcesByRepo,
  now: SourcesByRepo,
  repoId: string,
  kind: 'issues' | 'prs'
): boolean {
  const was = before?.[repoId]?.[kind]
  const is = now?.[repoId]?.[kind]
  return !!was && !!is && (was.owner !== is.owner || was.repo !== is.repo)
}

export const anyRepoMoved = (before: SourcesByRepo, now: SourcesByRepo): boolean =>
  Object.keys(now ?? {}).some(
    (repoId) =>
      comesFromElsewhere(before, now, repoId, 'issues') ||
      comesFromElsewhere(before, now, repoId, 'prs')
  )

/** The read list with the rows it couldn't ask for as the last one had them, so a refusal takes none away. */
export function keepUnreadRows(
  read: TaskListSnapshot,
  kept: TaskListSnapshot | undefined
): TaskListSnapshot {
  const unread = read.unread ?? []
  if (!kept || unread.length === 0) {
    return read
  }
  const parts = new Set(unread.map(({ repoId, type }) => (type ? `${repoId}\n${type}` : repoId)))
  const seen = new Set(read.items.map((item) => item.key))
  const missed = <Item extends TaskItem>(items: readonly Item[]) =>
    items.filter(
      (item) =>
        (item.provider === 'github' || item.provider === 'gitlab' || item.provider === 'gitea') &&
        !seen.has(item.key) &&
        (parts.has(item.source.repoId) || parts.has(`${item.source.repoId}\n${item.source.type}`))
    )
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
  const { sources } = kept.github
  const now = read.github.sources
  const rows = missed(kept.items).filter(
    ({ source }) =>
      !comesFromElsewhere(sources, now, source.repoId, source.type === 'pr' ? 'prs' : 'issues')
  )
  // Pages only line up at the width they were read with.
  const keptPages =
    pagination && kept.pagination?.perRepoLimit === pagination.perRepoLimit
      ? Object.entries(kept.pagination.nextPageByRepo).filter(([id]) =>
          rows.some(({ source }) => source.repoId === id)
        )
      : []
  return {
    ...read,
    items: sortWorkItemsByRecency([...read.items, ...rows], (item) => item.source),
    github: { ...read.github, sources: { ...sources, ...now } },
    ...(pagination && {
      pagination: {
        ...pagination,
        nextPageByRepo: { ...Object.fromEntries(keptPages), ...pagination.nextPageByRepo }
      }
    })
  }
}
