import type { AppState } from '@/store/types'
import type { Translate } from '@/i18n/use-translate'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import { getIndexedWorktreesById } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { parseActivitySourceKey } from '#shared/agent-status/presentation/activity-hidden-sources'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { TUI_AGENT_DISPLAY_NAMES } from '#shared/agent-launch/catalog/tui-agent-display-names'
import { isStructuredTab } from '#shared/agent-session/view/structured-agent-session-tab'
import type { Bot } from '#shared/bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  collectLayoutLeafIdsInOrder,
  resolveRootlessTerminalLayoutLeafId
} from '#shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { activityThreadRowCopy } from '../threads/activity-thread-presentation'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import {
  activityChatSessionId,
  activitySourceKeyReader,
  activitySourceKeys,
  type ActivitySourceKeys
} from './activity-source-keys'
import type { ActivitySourceRow } from './activity-source-tree'

const threadStartedAt = (thread: AgentPaneThread): number =>
  thread.events.reduce((first, event) => Math.min(first, event.timestamp), thread.latestTimestamp)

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
        at: threadStartedAt(entry.thread)
      }
    case 'item':
      return {
        ...keys,
        name:
          entry.item.chat.kind === 'home' ? entry.bot.name : entry.item.chat.title || entry.bot.name
      }
    case 'access':
      return keys
    case 'message':
      return {
        ...keys,
        name: entry.thread
          ? activityThreadRowCopy(entry.thread, t).taskTitle
          : isTuiAgent(entry.message.agent)
            ? TUI_AGENT_DISPLAY_NAMES[entry.message.agent]
            : undefined,
        // The thread keeps only its latest events, so the message itself may be older than all of them.
        at: entry.thread ? Math.min(threadStartedAt(entry.thread), entry.at) : entry.at
      }
  }
}

function terminalLeaves(state: AppState, tabId: string): readonly string[] {
  const layout = state.terminalLayoutsByTabId[tabId]
  if (layout?.root) {
    return collectLayoutLeafIdsInOrder(layout.root)
  }
  const leaf = layout ? resolveRootlessTerminalLayoutLeafId(layout) : null
  return leaf ? [leaf] : []
}

type SessionTab = { worktreeId: string; hostId: ExecutionHostId | undefined; name: string }

function openSessionTabs(state: AppState): ReadonlyMap<string, SessionTab[]> {
  const byId = new Map<string, SessionTab[]>()
  for (const [worktreeId, tabs] of ownWorkspaceEntries(state.unifiedTabsByWorktree)) {
    for (const tab of tabs) {
      const ids = isStructuredTab(tab)
        ? [activityChatSessionId(tab.entityId)]
        : tab.contentType === 'terminal'
          ? terminalLeaves(state, tab.entityId)
          : []
      for (const id of ids) {
        const copies = byId.get(id) ?? []
        copies.push({
          worktreeId,
          hostId: tab.executionHostId ?? undefined,
          name: tab.customLabel ?? tab.label
        })
        byId.set(id, copies)
      }
    }
  }
  return byId
}

export function hiddenActivitySourceRows(
  state: AppState,
  bots: readonly Bot[],
  hidden: ReadonlySet<string>
): ActivitySourceRow[] {
  const read = activitySourceKeyReader(state)
  let sessionTabs: ReadonlyMap<string, SessionTab[]> | null = null
  return Array.from(hidden).flatMap((key) => {
    const source = parseActivitySourceKey(key)
    if (source?.kind === 'workspace') {
      return [
        activitySourceKeys(state, bots, read, { worktreeId: source.id, hostId: source.hostId })
      ]
    }
    if (source?.kind !== 'session') {
      return []
    }
    sessionTabs ??= openSessionTabs(state)
    return (sessionTabs.get(source.id) ?? [])
      .flatMap((tab) => {
        const copies = getIndexedWorktreesById(selectWorktreesByRepo(state), tab.worktreeId)
        const worktree = copies.find(
          (entry) =>
            (entry.hostId ?? LOCAL_EXECUTION_HOST_ID) === (tab.hostId ?? LOCAL_EXECUTION_HOST_ID)
        )
        const keys = activitySourceKeys(state, bots, read, {
          worktreeId: tab.worktreeId,
          hostId: worktree?.hostId ?? tab.hostId,
          runtimeOwnerEnvironmentId: worktree?.runtimeOwnerEnvironmentId,
          session: source.id
        })
        return keys.path.at(-1) === key ? [{ ...keys, name: tab.name }] : []
      })
      .slice(0, 1)
  })
}
