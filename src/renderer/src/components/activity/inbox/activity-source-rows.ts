// Reads each Activity row's source and session name, and finds where a hidden session with no row lives.
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { getIntlLocale } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import { isStructuredTab } from '#shared/agent-session/view/structured-agent-session-tab'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import type { Bot } from '#shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { activityThreadRowCopy } from '../threads/activity-thread-presentation'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { activityChatSessionKey, type ActivityChatSession } from './activity-session-roots'
import { activitySourceKeys, type ActivitySourceKeys } from './activity-source-keys'
import { activitySourceLabel } from './activity-source-label'
import {
  activitySourceTree,
  type ActivitySourceNode,
  type ActivitySourceRow
} from './activity-source-tree'
import type { ActivitySourceLevel } from '#shared/agent-status/presentation/activity-hidden-sources'

/** The chats among the rows, whose `/clear` roots name them. */
export function activityRowChats(rows: readonly ActivityInboxEntry[]): ActivityChatSession[] {
  return rows.flatMap((row) => {
    if (row.kind === 'item') {
      return [{ sessionId: row.item.chat.id, hostId: row.bot.hostId }]
    }
    if (row.kind !== 'agent') {
      return []
    }
    const sessionId = chatPaneKeySessionId(row.thread.paneKey)
    return sessionId
      ? [{ sessionId, hostId: row.thread.worktree.hostId ?? LOCAL_EXECUTION_HOST_ID }]
      : []
  })
}

/** A row's session, named as its row is titled. */
export function namedActivityRow(
  keys: ActivitySourceKeys,
  entry: ActivityInboxEntry,
  t: Translate
): ActivitySourceRow {
  switch (entry.kind) {
    case 'agent':
      return {
        ...keys,
        name: activityThreadRowCopy(entry.thread, t).taskTitle,
        at: entry.thread.events.reduce(
          (first, event) => Math.min(first, event.timestamp),
          entry.thread.latestTimestamp
        )
      }
    case 'item':
      return {
        ...keys,
        name:
          entry.item.chat.kind === 'home' ? entry.bot.name : entry.item.chat.title || entry.bot.name
      }
    case 'access':
      return keys
  }
}

/** The open tab that holds the session, if any: its workspace and title. */
function tabOfSession(state: AppState, key: string): { worktreeId: string; name: string } | null {
  const id = key.slice('session:'.length)
  const terminalTabId = parsePaneKey(id)?.tabId
  for (const [worktreeId, tabs] of ownWorkspaceEntries(state.unifiedTabsByWorktree)) {
    const tab = tabs.find((candidate) =>
      isStructuredTab(candidate)
        ? activityChatSessionKey(candidate.entityId) === key
        : candidate.contentType === 'terminal' && candidate.entityId === terminalTabId
    )
    if (tab) {
      return { worktreeId, name: tab.customLabel ?? tab.label }
    }
  }
  return null
}

/** Hidden sessions and workspaces with no row now, so they still nest under their project. */
function hiddenRowsOf(
  state: AppState,
  bots: readonly Bot[],
  hidden: ReadonlySet<string>
): ActivitySourceRow[] {
  return Array.from(hidden).flatMap((key) => {
    if (key.startsWith('workspace:')) {
      return [activitySourceKeys(state, bots, { worktreeId: key.slice('workspace:'.length) })]
    }
    const tab = key.startsWith('session:') ? tabOfSession(state, key) : null
    return tab
      ? [{ ...activitySourceKeys(state, bots, { ...tab, session: key }), name: tab.name }]
      : []
  })
}

function startLabel(at: number): string {
  return new Intl.DateTimeFormat(getIntlLocale(), {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  }).format(at)
}

/** The source tree, named from the store as it is now; a hook's memo says when to rebuild it. */
export function namedActivitySourceTree(
  rows: readonly ActivitySourceRow[],
  hidden: ReadonlySet<string>,
  level: ActivitySourceLevel,
  bots: readonly Bot[],
  words: { unknown: string; session: string }
): ActivitySourceNode[] {
  const state = useAppStore.getState()
  return activitySourceTree(rows, hiddenRowsOf(state, bots, hidden), hidden, level, {
    label: (key) =>
      activitySourceLabel(state, bots, key) ??
      (key.startsWith('session:') ? words.session : words.unknown),
    startLabel
  })
}
