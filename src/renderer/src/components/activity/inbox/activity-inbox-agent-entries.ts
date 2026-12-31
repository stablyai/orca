// Agent rows of the inbox: every ask and finished turn, read or not, until cleared. Cleared turns never reach
// here (their events are cut off before threads are built).
import { useAppStore } from '@/store'
import type { Bot } from '#shared/bot-types'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import { buildPaneThread } from '../threads/activity-thread-builder'
import { activityThreadStatusId } from '../threads/activity-thread-presentation'
import { activityInboxKind, isActivityInboxToDo, unreadInboxReply } from './activity-inbox'
import { botOfWorkspace, isBotWorkspace } from './activity-inbox-bot-workspace'
import type { ActivityInboxEntry } from './activity-inbox-entries'

export type AgentEntry = Extract<ActivityInboxEntry, { kind: 'agent' }>
/** `null`: a thread that is not listed, or a bot's own finished turn (`hidden`). */
type CachedAgentEntry = { entry: AgentEntry | null; hidden: boolean }
/** Rebuilt whenever bots or workspace lineage change, since those decide a row's bot. */
export type AgentEntryCache = WeakMap<AgentPaneThread, CachedAgentEntry>

function agentEntryOf(thread: AgentPaneThread, bots: readonly Bot[]): CachedAgentEntry {
  const kind = activityInboxKind(thread)
  if (kind === null) {
    return { entry: null, hidden: false }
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
  // can fix, are. The rail dot asks the same.
  if (
    kind === 'outcome' &&
    activityThreadStatusId(result ?? thread) !== 'failed' &&
    isBotWorkspace(state, bots, thread.worktree)
  ) {
    return { entry: null, hidden: true }
  }
  // An agent blocked on you is a to-do: it stays until it is answered, read or not.
  const todo = kind === 'ask' && isActivityInboxToDo(thread)
  return {
    hidden: false,
    entry: {
      kind: 'agent',
      key: `agent:${thread.paneKey}`,
      at: result?.latestTimestamp ?? thread.latestTimestamp,
      ...(result ? { result } : {}),
      thread,
      ask: kind === 'ask',
      read: !thread.unread,
      ...(todo ? { todo: true as const } : {}),
      bot: botOfWorkspace(state, bots, thread.worktree)
    }
  }
}

export function agentEntriesOf(
  threads: readonly AgentPaneThread[],
  bots: readonly Bot[],
  cache: AgentEntryCache
): { entries: AgentEntry[]; hiddenUnread: AgentPaneThread[] } {
  const entries: AgentEntry[] = []
  // A bot's unread finished turns: not listed, but Mark all read still reads them, as it did when they were.
  const hiddenUnread: AgentPaneThread[] = []
  for (const thread of threads) {
    let cached = cache.get(thread)
    if (!cached) {
      cached = agentEntryOf(thread, bots)
      cache.set(thread, cached)
    }
    if (cached.entry) {
      entries.push(cached.entry)
    } else if (cached.hidden && thread.unread) {
      hiddenUnread.push(thread)
    }
  }
  return { entries, hiddenUnread }
}
