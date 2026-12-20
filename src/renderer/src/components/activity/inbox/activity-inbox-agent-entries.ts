// Agent rows of the inbox: every ask and finished turn, read or not, until cleared. Cleared turns never reach
// here (their events are cut off before threads are built); running and idle work is never listed.
import { useAppStore } from '@/store'
import type { Bot } from '../../../../../shared/bot-types'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import { activityThreadStatusId } from '../threads/activity-thread-presentation'
import { findBotByWorkspace } from '@/components/bots/bot-workspace'
import {
  getSettingsFocusedExecutionHostId,
  getWorktreeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  activityInboxKind,
  isActivityInboxBotHostVisible,
  isActivityInboxToDo
} from './activity-inbox'
import { botOfWorkspace, visibleWorkspaceHostIdSetOf } from './activity-inbox-bot-workspace'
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
  const bot = botOfWorkspace(state, bots, thread.worktree)
  // Classify against the unfiltered bot list so a hidden host's bot never falls into project threads.
  const ownerBot =
    bot ??
    (bots.length > 0
      ? (() => {
          const fallback = findBotByWorkspace(bots, thread.worktree.id)
          return fallback !== null && state.getKnownWorktreeById(thread.worktree.id) === undefined
            ? fallback
            : null
        })()
      : null)
  if (ownerBot !== null) {
    if (!isActivityInboxBotHostVisible(ownerBot.hostId, state.botsVisibleHostIds ?? null)) {
      return { entry: null, hidden: false }
    }
  } else {
    const visibleWorkspaceHosts = visibleWorkspaceHostIdSetOf(state)
    if (visibleWorkspaceHosts !== null) {
      const hostId = getWorktreeExecutionHostId(
        thread.worktree,
        thread.repo ?? undefined,
        getSettingsFocusedExecutionHostId(state.settings)
      )
      if (!visibleWorkspaceHosts.has(hostId)) {
        return { entry: null, hidden: false }
      }
    }
  }
  // A bot's finished turns are its own work, not news to you; what it needs from you, and a failure only you
  // can fix, are. Matches the rail dot's id-based fallback when the workspace is unknown to the store.
  if (kind === 'outcome' && activityThreadStatusId(thread) !== 'failed' && ownerBot !== null) {
    return { entry: null, hidden: true }
  }
  // An agent blocked on you is a to-do: it stays until it is answered, read or not.
  const todo = isActivityInboxToDo(thread)
  return {
    hidden: false,
    entry: {
      kind: 'agent',
      key: `agent:${thread.paneKey}`,
      at: thread.latestTimestamp,
      thread,
      ask: kind === 'ask',
      read: !thread.unread,
      ...(todo ? { todo: true as const } : {}),
      bot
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
