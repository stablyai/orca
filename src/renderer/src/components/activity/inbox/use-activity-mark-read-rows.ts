import { useMemo } from 'react'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import type { AgentEntry } from './activity-inbox-agent-entries'
import type { ItemEntry } from './activity-inbox-bot-item-reads'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { activityEntryOrigin, isActivityOwnerRequest } from './activity-source-filter'
import {
  activitySessionId,
  worktreeSourceOrigin,
  type ActivitySourceOrigin
} from './activity-source-keys'

export function useActivityMarkReadRows(
  agentEntries: readonly AgentEntry[],
  hiddenUnread: readonly AgentPaneThread[],
  entries: readonly ActivityInboxEntry[],
  applySources: <T>(
    rows: readonly T[],
    originOf: (row: T) => ActivitySourceOrigin | null,
    isOwnerRequest?: (row: T) => boolean
  ) => T[]
) {
  const listedAgentEntries = useMemo(
    () => applySources(agentEntries, activityEntryOrigin, isActivityOwnerRequest),
    [applySources, agentEntries]
  )
  const agentThreads = useMemo(
    () => listedAgentEntries.map((entry) => entry.thread),
    [listedAgentEntries]
  )
  // To-dos are left alone: an agent blocked on you stays unread until you open it or answer it.
  const markAllReadThreads = useMemo(
    () => [
      ...listedAgentEntries.filter((entry) => !entry.todo).map((entry) => entry.thread),
      ...applySources(hiddenUnread, (thread) => ({
        ...worktreeSourceOrigin(thread.worktree),
        session: activitySessionId(thread.paneKey)
      }))
    ],
    [listedAgentEntries, hiddenUnread, applySources]
  )
  const unreadItemRows = useMemo(
    () =>
      applySources(entries, activityEntryOrigin).filter(
        (entry): entry is ItemEntry =>
          entry.kind === 'item' && !entry.gone && !entry.todo && !entry.read
      ),
    [entries, applySources]
  )
  return { agentThreads, markAllReadThreads, unreadItemRows }
}
