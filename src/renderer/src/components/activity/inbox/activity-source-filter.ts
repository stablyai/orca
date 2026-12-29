import { activitySourceKindOf } from '#shared/agent-status/presentation/activity-hidden-sources'
import {
  ACTIVITY_SOURCE_LEVELS,
  type ActivitySourceLevel
} from '#shared/agent-status/presentation/agents-view-thread-filters'
import {
  activityChatSessionId,
  activitySessionId,
  botSourceOrigin,
  worktreeSourceOrigin,
  type KnownBotSourceOrigin
} from './activity-source-keys'
import type { ActivityInboxEntry } from './activity-inbox-entries'

export function activityEntryOrigin(entry: ActivityInboxEntry): KnownBotSourceOrigin | null {
  switch (entry.kind) {
    case 'agent':
      return {
        ...worktreeSourceOrigin(entry.thread.worktree),
        bot: entry.bot,
        session: activitySessionId(entry.thread.paneKey)
      }
    case 'item':
      return { ...botSourceOrigin(entry.bot), session: activityChatSessionId(entry.item.chat.id) }
    case 'access':
      return entry.bot ? botSourceOrigin(entry.bot) : null
  }
}

export function activitySourceLevel(path: readonly string[], index: number): ActivitySourceLevel {
  switch (activitySourceKindOf(path[index])) {
    case 'group':
      return 'group'
    case 'session':
      return 'session'
    case 'workspace':
      // A workspace with no project stands as its own.
      return index > 0 && activitySourceKindOf(path[index - 1]) !== 'group'
        ? 'workspace'
        : 'project'
    case 'repo':
    case 'folder':
    case 'bot':
    case null:
      return 'project'
  }
}

export const isActivitySourceLevelWithin = (
  level: ActivitySourceLevel,
  limit: ActivitySourceLevel
): boolean => ACTIVITY_SOURCE_LEVELS.indexOf(level) <= ACTIVITY_SOURCE_LEVELS.indexOf(limit)

export function activityChipKey(path: readonly string[], level: ActivitySourceLevel): string {
  return (
    path.findLast((_, index) =>
      isActivitySourceLevelWithin(activitySourceLevel(path, index), level)
    ) ?? path[0]
  )
}

/** An agent blocked on you or a bot's access request: hiding its source never hides it. */
export const isActivityOwnerRequest = (entry: ActivityInboxEntry): boolean =>
  entry.kind === 'access' || (entry.kind === 'agent' && entry.todo === true)

export function filterActivityBySource<T>(
  rows: readonly T[],
  pathOf: (row: T) => readonly string[] | null,
  hidden: ReadonlySet<string>,
  level: ActivitySourceLevel,
  selected: string | null,
  isOwnerRequest: (row: T) => boolean
): T[] {
  return rows.filter((row) => {
    const path = pathOf(row)
    return (
      !path ||
      ((isOwnerRequest(row) || !path.some((key) => hidden.has(key))) &&
        (!selected || activityChipKey(path, level) === selected))
    )
  })
}
