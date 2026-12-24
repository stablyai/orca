// Agent rows of the inbox: every ask and finished turn, read or not, until cleared. Cleared turns never reach
// here (their events are cut off before threads are built); running and idle work is never listed.
import { useAppStore } from '@/store'
import type { Bot } from '../../../../../shared/bot-types'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import { activityThreadStatusId } from '../threads/activity-thread-presentation'
import { findBotByWorkspace } from '@/components/bots/bot-workspace'
import { activityInboxKind, isActivityInboxToDo } from './activity-inbox'
import { botOfWorkspace } from './activity-inbox-bot-workspace'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { isExecutionHostHidden } from '../../../../../shared/execution-host/hidden-remote-hosts'
import { readHiddenExecutionHostIdSet } from '@/runtime/hosts/hidden/read-hidden-remote-hosts'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

export type AgentEntry = Extract<ActivityInboxEntry, { kind: 'agent' }>
/** `null`: a thread that is not listed, or a bot's own finished turn (`hidden`). */
type CachedAgentEntry = { entry: AgentEntry | null; hidden: boolean }
/** Rebuilt whenever bots, hidden hosts, or workspace lineage change, since those decide a row's bot. */
export type AgentEntryCache = WeakMap<AgentPaneThread, CachedAgentEntry>

const cacheHiddenHostsKey = new WeakMap<AgentEntryCache, string>()

function hiddenHostsCacheKey(hiddenHostIds: ReadonlySet<ExecutionHostId>): string {
  return hiddenHostIds.size === 0 ? '' : [...hiddenHostIds].sort().join('\0')
}

function agentEntryOf(
  thread: AgentPaneThread,
  bots: readonly Bot[],
  hiddenHostIds: ReadonlySet<ExecutionHostId>
): CachedAgentEntry {
  const kind = activityInboxKind(thread)
  if (kind === null) {
    return { entry: null, hidden: false }
  }
  const state = useAppStore.getState()
  const visibleBots =
    hiddenHostIds.size > 0
      ? bots.filter((candidate) => !isExecutionHostHidden(candidate.hostId, hiddenHostIds))
      : bots
  const bot = botOfWorkspace(state, visibleBots, thread.worktree)
  // A bot's finished turns are its own work, not news to you; what it needs from you, and a failure only you
  // can fix, are. Matches the rail dot's id-based fallback when the workspace is unknown to the store.
  if (
    kind === 'outcome' &&
    activityThreadStatusId(thread) !== 'failed' &&
    (bot !== null ||
      (visibleBots.length > 0 &&
        findBotByWorkspace(visibleBots, thread.worktree.id) !== null &&
        state.getKnownWorktreeById(thread.worktree.id) === undefined))
  ) {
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
  cache: AgentEntryCache,
  hiddenHostIds: ReadonlySet<ExecutionHostId> = readHiddenExecutionHostIdSet(useAppStore.getState())
): { entries: AgentEntry[]; hiddenUnread: AgentPaneThread[] } {
  const key = hiddenHostsCacheKey(hiddenHostIds)
  const cacheInvalidated = cacheHiddenHostsKey.get(cache) !== key
  if (cacheInvalidated) {
    cacheHiddenHostsKey.set(cache, key)
  }
  const entries: AgentEntry[] = []
  // A bot's unread finished turns: not listed, but Mark all read still reads them, as it did when they were.
  const hiddenUnread: AgentPaneThread[] = []
  for (const thread of threads) {
    let cached = cacheInvalidated ? undefined : cache.get(thread)
    if (!cached) {
      cached = agentEntryOf(thread, bots, hiddenHostIds)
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
