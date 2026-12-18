import { parseAgentStatusPaneIdentity } from '../../../../../shared/agent-status/identity/agent-status-worktree-attribution'
import type { Worktree } from '../../../../../shared/worktree/types'
import { structuredTabPaneKey } from '@/components/native-chat/session/status/structured-agent-session-tabs'
import type { StructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import { findIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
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
  const terminalIds = new Map<string, Set<string>>()
  for (const [workspace, tabs] of Object.entries(storeData.tabsByWorktree)) {
    terminalIds.set(workspace, new Set(tabs.map((tab) => tab.id)))
  }
  const threads = allThreads.filter(
    (thread) =>
      chatPaneKeySessionId(thread.paneKey) ||
      thread.currentAgentState ||
      terminalIds.get(thread.worktree.id)?.has(thread.tab.id)
  )
  const represented = new Set(threads.map((thread) => thread.tab.id))
  const keys = new Set(threads.map((thread) => thread.paneKey))
  function add(tab: TerminalTab, paneKey: string, agentType: string, host?: ExecutionHostId) {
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
      paneTitle:
        tab.customTitle || (storeData.generatedTitlesEnabled && tab.generatedTitle) || newTitle,
      currentAgentState: null,
      currentAgentEntry: null,
      latestTimestamp: tab.createdAt,
      latestEvent: null,
      events: [],
      responsePreview: '',
      unread: false
    })
  }
  const orchestration = storeData.runtimeAgentOrchestrationByPaneKey
  const workerTabs = new Set(
    Object.keys(orchestration).map((key) => parseAgentStatusPaneIdentity(key)?.tabId)
  )
  for (const chat of storeData.structuredTabs) {
    const tab = terminalTabFromAgentSessionTab(chat, names)
    add(
      { ...tab, generatedTitle: chat.generatedLabel },
      structuredTabPaneKey(chat),
      chat.agentSessionAgent ?? 'unknown',
      chat.executionHostId ?? names.get(chat)?.owner ?? undefined
    )
  }
  for (const [worktreeId, tabs] of Object.entries(storeData.tabsByWorktree)) {
    const hosts = new Map<string, ExecutionHostId | undefined>()
    for (const item of storeData.activityTabs[worktreeId] ?? []) {
      if (item.contentType === 'terminal') {
        hosts.set(item.entityId, item.executionHostId)
      }
    }
    for (const tab of tabs) {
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
