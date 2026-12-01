import type { AppState } from '@/store/types'
import type { Bot } from '../../../../../shared/bot-types'
import { activityThreadStatusId } from '../threads/activity-thread-presentation'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import { activityInboxKind, isActivityInboxToDo } from './activity-inbox'
import { botOfWorkspace, isBotWorkspaceId } from './activity-inbox-bot-workspace'
import type { ActivityInboxEntry } from './activity-inbox-entries'

type AgentEntry = Extract<ActivityInboxEntry, { kind: 'agent' }>

export function agentEntriesOf(
  state: AppState,
  threads: readonly AgentPaneThread[],
  bots: readonly Bot[]
): { entries: AgentEntry[]; hiddenUnread: AgentPaneThread[] } {
  const entries: AgentEntry[] = []
  // A bot's unread finished turns: not listed, but Mark all read still clears them, as it did when they were.
  const hiddenUnread: AgentPaneThread[] = []
  for (const thread of threads) {
    const kind = activityInboxKind(thread)
    // Read rows leave; an agent blocked on you is a to-do and stays until it is answered.
    const todo = kind !== null && isActivityInboxToDo(thread)
    if (kind === null || (!thread.unread && !todo)) {
      continue
    }
    // A bot's finished turns are its own work, not news to you; what it needs from you, and a failure only you
    // can fix, are. The same id-based check as the rail dot's, so the two never disagree.
    const hidden =
      kind === 'outcome' &&
      activityThreadStatusId(thread) !== 'failed' &&
      isBotWorkspaceId(state, bots, thread.worktree.id)
    if (hidden) {
      hiddenUnread.push(thread)
      continue
    }
    entries.push({
      kind: 'agent',
      key: `agent:${thread.paneKey}`,
      at: thread.latestTimestamp,
      thread,
      ask: kind === 'ask',
      ...(todo ? { todo: true as const } : {}),
      bot: botOfWorkspace(state, bots, thread.worktree)
    })
  }
  return { entries, hiddenUnread }
}
