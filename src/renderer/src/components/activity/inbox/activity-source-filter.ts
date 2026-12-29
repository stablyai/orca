import { activitySourceKindOf } from '#shared/agent-status/presentation/activity-hidden-sources'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { OwnerMessage } from '#shared/owner-messages/owner-message'
import type { Bot } from '#shared/bot-types'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import {
  activityChatSessionId,
  activitySessionId,
  botSourceOrigin,
  worktreeSourceOrigin,
  type ActivitySourceOrigin,
  type KnownBotSourceOrigin
} from './activity-source-keys'
import type { ActivityInboxEntry } from './activity-inbox-entries'

const threadOrigin = (thread: AgentPaneThread, bot: Bot | null): KnownBotSourceOrigin => ({
  ...worktreeSourceOrigin(thread.worktree),
  bot,
  session: activitySessionId(thread.paneKey)
})

export function ownerMessageOrigin(
  message: Pick<OwnerMessage, 'worktreeId' | 'paneKey' | 'orcaSessionId'>,
  workspaceHostId: ExecutionHostId | null
): ActivitySourceOrigin | null {
  if (!message.worktreeId) {
    return null
  }
  return {
    worktreeId: message.worktreeId,
    hostId: workspaceHostId ?? undefined,
    session: message.paneKey
      ? activitySessionId(message.paneKey)
      : message.orcaSessionId && activityChatSessionId(message.orcaSessionId)
  }
}

export function activityEntryOrigin(entry: ActivityInboxEntry): KnownBotSourceOrigin | null {
  switch (entry.kind) {
    case 'agent':
      return threadOrigin(entry.thread, entry.bot)
    case 'message': {
      if (entry.thread && entry.message.worktreeId) {
        return threadOrigin(entry.thread, entry.bot)
      }
      const origin = ownerMessageOrigin(entry.message, entry.workspaceHostId)
      return origin && { ...origin, bot: entry.bot }
    }
    case 'item':
      return { ...botSourceOrigin(entry.bot), session: activityChatSessionId(entry.item.chat.id) }
    case 'access':
      return entry.bot ? botSourceOrigin(entry.bot) : null
  }
}

export type ActivitySourceLevel = 'group' | 'project' | 'workspace' | 'session'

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

export const activityProjectKey = (path: readonly string[]): string =>
  path.findLast((_, index) => activitySourceLevel(path, index) === 'project') ?? path[0]

/** An agent blocked on you or a bot's access request: hiding its source never hides it. */
export const isActivityOwnerRequest = (entry: ActivityInboxEntry): boolean =>
  entry.kind === 'access' || (entry.kind === 'agent' && entry.todo === true)

export function filterActivityBySource<T>(
  rows: readonly T[],
  pathOf: (row: T) => readonly string[] | null,
  hidden: ReadonlySet<string>,
  isOwnerRequest: (row: T) => boolean
): T[] {
  return rows.filter((row) => {
    const path = pathOf(row)
    return !path || isOwnerRequest(row) || !path.some((key) => hidden.has(key))
  })
}
