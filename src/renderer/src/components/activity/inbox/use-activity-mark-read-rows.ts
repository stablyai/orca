// What Mark all read reaches: the rows of the listed sources, never a hidden one's.
import { useMemo } from 'react'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import type { AgentEntry } from './activity-inbox-agent-entries'
import type { ItemEntry } from './activity-inbox-bot-item-reads'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { activitySessionKey } from './activity-session-roots'
import { activityEntryOrigin } from './activity-source-filter'
import type { ActivitySourceOrigin } from './activity-source-keys'

export function useActivityMarkReadRows(
  agentEntries: readonly AgentEntry[],
  hiddenUnread: readonly AgentPaneThread[],
  entries: readonly ActivityInboxEntry[],
  applySources: <T>(rows: readonly T[], originOf: (row: T) => ActivitySourceOrigin | null) => T[]
) {
  const listedAgentEntries = useMemo(
    () => applySources(agentEntries, activityEntryOrigin),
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
        worktreeId: thread.worktree.id,
        hostId: thread.worktree.hostId,
        runtimeOwnerEnvironmentId: thread.worktree.runtimeOwnerEnvironmentId,
        session: activitySessionKey(thread.paneKey)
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
