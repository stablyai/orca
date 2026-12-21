import type { AgentPaneThread } from '../../activity/threads/activity-thread-types'
import { getTerminalTabOwners } from '@/store/terminals/ownership/terminal-tab-owner-index'
import { parseAgentStatusPaneIdentity } from '../../../../../shared/agent-status/identity/agent-status-worktree-attribution'
import type { Worktree } from '../../../../../shared/worktree/types'
import { structuredTabPaneKey } from '@/components/native-chat/session/status/structured-agent-session-tabs'
import type { StructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import { findIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
import { paneTitleForEntry } from '../../activity/threads/activity-thread-presentation'
import type { ActivityThreadSnapshot } from '../../activity/threads/activity-thread-projection'
import { terminalTabFromAgentSessionTab } from '../../activity/events/activity-event-builder-context'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { chatPaneKeySessionId } from '../../../../../shared/agent-session/view/chat-pane-address'

// Activity starts at the first status event. Keep new chats and launched CLIs reachable before then.
export function sidebarThreads(
  { allThreads, storeData }: ActivityThreadSnapshot,
  names: StructuredChatTabNames,
  newTitle: string,
  isBotWorkspace: (workspace: Worktree) => boolean
) {
  const owners = getTerminalTabOwners(storeData.tabsByWorktree)
  const threads = allThreads.filter(
    (thread) =>
      chatPaneKeySessionId(thread.paneKey) ||
      thread.currentAgentState ||
      owners.get(thread.tab.id) === thread.worktree.id
  )
  const represented = new Set(threads.map((thread) => thread.tab.id))
  const keys = new Set(threads.map((thread) => thread.paneKey))
  function add(
    tab: TerminalTab,
    paneKey: string,
    agentType: string,
    host?: ExecutionHostId,
    paneEntry?: AgentPaneThread['paneEntry']
  ) {
    if (keys.has(paneKey)) {
      return
    }
    const worktree = storeData.getKnownWorktreeById(tab.worktreeId, host)
    if (!worktree || worktree.isArchived) {
      return
    }
    const owner = host ?? worktree.hostId
    const repo = owner
      ? findIndexedRepoOwnerForHost(storeData.repos, worktree.repoId, owner)
      : (storeData.repoMap.get(worktree.repoId) ?? null)
    keys.add(paneKey)
    threads.push({
      tab,
      paneKey,
      worktree,
      repo,
      agentType,
      paneEntry,
      paneTitle: paneEntry
        ? paneTitleForEntry(paneEntry, tab, storeData.generatedTitlesEnabled)
        : tab.customTitle || (storeData.generatedTitlesEnabled && tab.generatedTitle) || newTitle,
      currentAgentState: null,
      currentAgentEntry: null,
      latestTimestamp: paneEntry?.stateStartedAt ?? tab.createdAt,
      latestEvent: null,
      events: [],
      responsePreview: '',
      unread: false
    })
  }
  // Clearing Activity removes its events, but the pane still owns the same conversation.
  function clearedEntry(paneKey: string, workspace: string) {
    const cutoff = storeData.activityClearedAtByPaneKey[paneKey]
    const entry = cutoff ? storeData.agentStatusByPaneKey.get(paneKey) : undefined
    return entry?.state === 'done' &&
      !entry.sessionBoundary &&
      (!entry.worktreeId || entry.worktreeId === workspace) &&
      entry.stateStartedAt <= cutoff
      ? entry
      : undefined
  }
  const orchestration = storeData.runtimeAgentOrchestrationByPaneKey
  const workerTabs = new Set(
    Object.keys(orchestration).map((key) => parseAgentStatusPaneIdentity(key)?.tabId)
  )
  for (const chat of storeData.structuredTabs) {
    const paneKey = structuredTabPaneKey(chat)
    if (keys.has(paneKey)) {
      continue
    }
    const tab = terminalTabFromAgentSessionTab(chat, names)
    const entry = clearedEntry(paneKey, tab.worktreeId)
    add(
      { ...tab, generatedTitle: chat.generatedLabel },
      paneKey,
      entry?.agentType ?? chat.agentSessionAgent ?? 'unknown',
      chat.executionHostId ?? names.get(chat)?.owner ?? undefined,
      entry
    )
  }
  for (const worktreeId of new Set(owners.values())) {
    const tabs = storeData.tabsByWorktree[worktreeId]
    const hosts = new Map<string, ExecutionHostId | undefined>()
    for (const item of storeData.activityTabs[worktreeId] ?? []) {
      if (item.contentType === 'terminal') {
        hosts.set(item.entityId, item.executionHostId)
      }
    }
    for (const tab of tabs) {
      for (const paneKey of storeData.agentStatusByPaneKey.keysForTab(tab.id)) {
        if (keys.has(paneKey) || chatPaneKeySessionId(paneKey)) {
          continue
        }
        const entry = clearedEntry(paneKey, worktreeId)
        if (entry) {
          represented.add(tab.id)
          add(
            tab,
            paneKey,
            entry.agentType ?? tab.launchAgent ?? 'unknown',
            hosts.get(tab.id),
            entry
          )
        }
      }
      if (!tab.launchAgent || represented.has(tab.id) || workerTabs.has(tab.id)) {
        continue
      }
      add(tab, `launch-${tab.id}`, tab.launchAgent, hosts.get(tab.id))
    }
  }
  // Filter after merging so a hidden agent cannot reappear as its tab's startup row.
  return threads
    .filter(
      (thread) =>
        !thread.worktree.isArchived &&
        !thread.worktree.botOwner &&
        !thread.worktree.orchestrationProvenance &&
        !isBotWorkspace(thread.worktree) &&
        !orchestration[thread.paneKey] &&
        !thread.paneEntry?.orchestration &&
        !thread.currentAgentEntry?.orchestration &&
        !thread.latestEvent?.entry.orchestration &&
        !thread.events.some((event) => event.entry.orchestration)
    )
    .sort((a, b) => b.latestTimestamp - a.latestTimestamp)
}
