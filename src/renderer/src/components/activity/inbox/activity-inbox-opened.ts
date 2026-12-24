import type { AgentPaneThread } from '../threads/activity-thread-types'
import { activityInboxKind } from './activity-inbox'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import type { Bot } from '../../../../../shared/bot-types'
import {
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { isExecutionHostHidden } from '../../../../../shared/execution-host/hidden-remote-hosts'

function openedEntryHostId(opened: ActivityInboxEntry): ExecutionHostId | null {
  if (opened.kind === 'agent') {
    return getWorktreeExecutionHostId(
      opened.thread.worktree,
      opened.thread.repo ?? undefined,
      LOCAL_EXECUTION_HOST_ID
    )
  }
  if (opened.kind === 'item') {
    return opened.bot.hostId
  }
  return opened.request.hostId
}

/**
 * The last opened row stays until another opens, even once it stops being listed (its agent went back to work,
 * its item was answered). Agent rows follow their pane and bot ownership; missing panes/items are marked gone.
 * Access requests must stay live.
 */
export function withOpenedEntry(
  entries: ActivityInboxEntry[],
  opened: ActivityInboxEntry | null,
  threads: readonly AgentPaneThread[],
  botOfThread?: (thread: AgentPaneThread) => Bot | null,
  hiddenHostIds?: ReadonlySet<ExecutionHostId>
): ActivityInboxEntry[] {
  if (
    !opened ||
    (hiddenHostIds &&
      hiddenHostIds.size > 0 &&
      isExecutionHostHidden(openedEntryHostId(opened), hiddenHostIds)) ||
    entries.some((entry) => entry.key === opened.key)
  ) {
    return entries
  }
  if (opened.kind === 'access') {
    return entries
  }
  if (opened.kind !== 'agent') {
    return [...entries, { ...opened, gone: true }]
  }
  const thread = threads.find((candidate) => candidate.paneKey === opened.thread.paneKey)
  if (!thread) {
    return [...entries, { ...opened, gone: true }]
  }
  // Listed again only once it no longer waits on you, so it is no to-do now.
  const { todo: _wasToDo, ...rest } = opened
  return [
    ...entries,
    {
      ...rest,
      openedOnly: true,
      thread,
      bot: botOfThread ? botOfThread(thread) : opened.bot,
      at: thread.latestTimestamp,
      ask: activityInboxKind(thread) === 'ask',
      read: !thread.unread
    }
  ]
}
