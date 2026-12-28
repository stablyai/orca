// Pure source filter for Activity rows. Rows reach it through their workspace and session, so any row
// kind that names a `worktreeId` filters the same way.
import {
  ACTIVITY_SOURCE_LEVELS,
  type ActivitySourceLevel
} from '#shared/agent-status/presentation/activity-hidden-sources'
import { activityChatSessionKey, activitySessionKey } from './activity-session-roots'
import { botSourceOrigin, type ActivitySourceOrigin } from './activity-source-keys'
import type { ActivityInboxEntry } from './activity-inbox-entries'

export function activityEntryOrigin(entry: ActivityInboxEntry): ActivitySourceOrigin | null {
  switch (entry.kind) {
    case 'agent':
      return {
        worktreeId: entry.thread.worktree.id,
        hostId: entry.thread.worktree.hostId,
        runtimeOwnerEnvironmentId: entry.thread.worktree.runtimeOwnerEnvironmentId,
        bot: entry.bot,
        session: activitySessionKey(entry.thread.paneKey)
      }
    case 'item':
      return { ...botSourceOrigin(entry.bot), session: activityChatSessionKey(entry.item.chat.id) }
    case 'access':
      return entry.bot ? botSourceOrigin(entry.bot) : null
  }
}

/** How fine the key at `index` is, as an index into the levels. */
export function activitySourceRank(path: readonly string[], index: number): number {
  const key = path[index]
  if (key.startsWith('group:')) {
    return 0
  }
  if (key.startsWith('session:')) {
    return 3
  }
  // A workspace with no project stands as its own.
  const first = index === 0 || path[index - 1].startsWith('group:')
  return key.startsWith('workspace:') && !first ? 2 : 1
}

/** The source a row counts under at `level`: its finest key that is not finer than the level. */
export function activityChipKey(path: readonly string[], level: ActivitySourceLevel): string {
  const limit = ACTIVITY_SOURCE_LEVELS.indexOf(level)
  return path.findLast((_, index) => activitySourceRank(path, index) <= limit) ?? path[0]
}

/** Rows with no hidden key, narrowed to one chip when `selected`. A row with no source always shows. */
export function filterActivityBySource<T>(
  rows: readonly T[],
  pathOf: (row: T) => readonly string[] | null,
  hidden: ReadonlySet<string>,
  level: ActivitySourceLevel,
  selected: string | null = null
): T[] {
  return rows.filter((row) => {
    const path = pathOf(row)
    if (!path) {
      return selected === null
    }
    return (
      !path.some((key) => hidden.has(key)) &&
      (!selected || activityChipKey(path, level) === selected)
    )
  })
}
