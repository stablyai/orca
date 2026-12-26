// Agent rows of the inbox: every ask and finished turn, read or not, until cleared. Cleared turns never reach
// here (their events are cut off before threads are built); running and idle work is never listed.
import { useAppStore } from '@/store'
import type { Bot } from '../../../../../shared/bot-types'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import { activityThreadStatusId } from '../threads/activity-thread-presentation'
import { activityInboxKind, isActivityInboxToDo } from './activity-inbox'
import { botOfWorkspace, isBotWorkspace } from './activity-inbox-bot-workspace'
import type { ActivityInboxEntry } from './activity-inbox-entries'

export type AgentEntry = Extract<ActivityInboxEntry, { kind: 'agent' }>
/** `null`: not listed. Rebuilt whenever bots or workspace lineage change, since those decide a row's bot. */
export type AgentEntryCache = WeakMap<AgentPaneThread, AgentEntry | null>

function agentEntryOf(thread: AgentPaneThread, bots: readonly Bot[]): AgentEntry | null {
  const kind = activityInboxKind(thread)
  if (kind === null) {
    return null
  }
  const state = useAppStore.getState()
  // A bot's finished turns are its own work, not news to you; what it needs from you, and a failure only you
  // can fix, are. The rail dot asks the same.
  if (
    kind === 'outcome' &&
    activityThreadStatusId(thread) !== 'failed' &&
    isBotWorkspace(state, bots, thread.worktree)
  ) {
    return null
  }
  // An agent blocked on you is a to-do: it stays until it is answered, read or not.
  const todo = isActivityInboxToDo(thread)
  return {
    kind: 'agent',
    key: `agent:${thread.paneKey}`,
    at: thread.latestTimestamp,
    thread,
    ask: kind === 'ask',
    read: !thread.unread,
    ...(todo ? { todo: true as const } : {}),
    bot: botOfWorkspace(state, bots, thread.worktree)
  }
}

export function agentEntriesOf(
  threads: readonly AgentPaneThread[],
  bots: readonly Bot[],
  cache: AgentEntryCache
): AgentEntry[] {
  const entries: AgentEntry[] = []
  for (const thread of threads) {
    let entry = cache.get(thread)
    if (entry === undefined) {
      entry = agentEntryOf(thread, bots)
      cache.set(thread, entry)
    }
    if (entry) {
      entries.push(entry)
    }
  }
  return entries
}
