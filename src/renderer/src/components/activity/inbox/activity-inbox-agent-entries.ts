// Agent rows of the inbox: every ask and finished turn, read or not, until cleared. Cleared turns never reach
// here (their events are cut off before threads are built); running and stopped work is listed only by Show all chats.
import { useAppStore } from '@/store'
import type { Bot } from '#shared/bot-types'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import { buildPaneThread } from '../threads/activity-thread-builder'
import { activityThreadStatusId } from '../threads/activity-thread-presentation'
import { isRunningActivityState } from '../events/activity-event-state'
import {
  activityInboxKind,
  isActivityInboxToDo,
  isChildWorkerThread,
  unreadInboxReply
} from './activity-inbox'
import { botOfWorkspace, isBotWorkspace } from './activity-inbox-bot-workspace'
import type { ActivityInboxEntry } from './activity-inbox-entries'

export type AgentEntry = Extract<ActivityInboxEntry, { kind: 'agent' }>
/** `null`: not listed. Rebuilt whenever bots, workspace lineage or Show all chats change, since those decide a row. */
export type AgentEntryCache = WeakMap<AgentPaneThread, AgentEntry | null>

function agentEntryOf(
  thread: AgentPaneThread,
  bots: readonly Bot[],
  showAllChats: boolean
): AgentEntry | null {
  const kind = activityInboxKind(thread)
  if (kind === null && (!showAllChats || isChildWorkerThread(thread))) {
    return null
  }
  const state = useAppStore.getState()
  const reply = kind === 'outcome' ? unreadInboxReply(thread) : undefined
  const result =
    reply &&
    buildPaneThread(
      thread.paneKey,
      { events: [reply], live: undefined, paneEntry: reply.entry },
      state.settings?.tabAutoGenerateTitle === true
    )
  // A bot's finished turns are its own work, not news to you; what it needs from you, and a failure only you
  // can fix, are. The rail dot asks the same. Show all chats lists them without lighting the dot: bots finish
  // turns all day.
  if (
    !showAllChats &&
    kind === 'outcome' &&
    activityThreadStatusId(result ?? thread) !== 'failed' &&
    isBotWorkspace(state, bots, thread.worktree)
  ) {
    return null
  }
  // An agent blocked on you is a to-do: it stays until it is answered, read or not.
  const todo = kind === 'ask' && isActivityInboxToDo(thread)
  // Only a chat the default inbox leaves out is progress. Its running turn is unread from the start, so draws read.
  const running = kind === null && isRunningActivityState(thread.currentAgentState)
  // Unread comes only from events, so a pane with none has nothing to mark unread.
  const liveOnly = kind === null && !running && thread.events.length === 0
  return {
    kind: 'agent',
    key: `agent:${thread.paneKey}`,
    at: result?.latestTimestamp ?? thread.latestTimestamp,
    ...(result ? { result } : {}),
    thread,
    ask: kind === 'ask',
    read: running || !thread.unread,
    ...(todo ? { todo: true as const } : {}),
    ...(running ? { running: true as const } : {}),
    ...(liveOnly ? { liveOnly: true as const } : {}),
    bot: botOfWorkspace(state, bots, thread.worktree)
  }
}

export function agentEntriesOf(
  threads: readonly AgentPaneThread[],
  bots: readonly Bot[],
  cache: AgentEntryCache,
  showAllChats: boolean
): AgentEntry[] {
  const entries: AgentEntry[] = []
  for (const thread of threads) {
    let entry = cache.get(thread)
    if (entry === undefined) {
      entry = agentEntryOf(thread, bots, showAllChats)
      cache.set(thread, entry)
    }
    if (entry) {
      entries.push(entry)
    }
  }
  return entries
}
