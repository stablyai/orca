import type { AgentPaneThread } from '../../activity/threads/activity-thread-types'
import { launchPaneKey, type SidebarThread } from './thread-record'
import { getTerminalTabOwners } from '@/store/terminals/ownership/terminal-tab-owner-index'
import { parseAgentStatusPaneIdentity } from '../../../../../shared/agent-status/identity/agent-status-worktree-attribution'
import type { Worktree } from '../../../../../shared/worktree/types'
import { structuredTabPaneKey } from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'
import type { StructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import { findIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
import { isProgramStatusRow } from '../../../../../shared/program-status/program-status-row'
import { paneTitleForEntry } from '../../activity/threads/activity-thread-presentation'
import type { ActivityThreadSnapshot } from '../../activity/threads/activity-thread-projection'
import { terminalTabFromAgentSessionTab } from '../../activity/events/activity-event-builder-context'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { aiVaultTitleOfSession } from '../../../../../shared/ai-vault/contracts/ai-vault-session-title'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { chatPaneKeySessionId } from '../../../../../shared/agent-session/view/chat-pane-address'
import {
  applyTabDropAsToday,
  dropTabThroughLayoutOwner
} from '@/runtime/workspace-layout/commands/tab-group-layout-owner-commands'
import {
  structuredAgentSessionOwnerForTab,
  resolveStructuredAgentSessionOwner
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { createThreadOwnerChangeCheck } from './start-thread'
import { useAppStore } from '@/store'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'

export function workerThread(
  thread: SidebarThread,
  orchestration: ActivityThreadSnapshot['storeData']['runtimeAgentOrchestrationByPaneKey']
) {
  return Boolean(
    orchestration[thread.paneKey] ||
    thread.paneEntry?.orchestration ||
    thread.currentAgentEntry?.orchestration ||
    thread.latestEvent?.entry.orchestration ||
    thread.events.some((event) => event.entry.orchestration)
  )
}

export function visibleThread(
  thread: SidebarThread,
  store: ActivityThreadSnapshot['storeData'],
  isBotWorkspace: (workspace: Worktree) => boolean
) {
  return (
    !thread.worktree.isArchived &&
    !thread.worktree.botOwner &&
    !thread.worktree.orchestrationProvenance &&
    !isBotWorkspace(thread.worktree) &&
    !workerThread(thread, store.runtimeAgentOrchestrationByPaneKey)
  )
}

export function representedThread(thread: SidebarThread, owners: ReadonlyMap<string, string>) {
  return (
    chatPaneKeySessionId(thread.paneKey) ||
    thread.currentAgentState ||
    owners.get(thread.tab.id) === thread.worktree.id
  )
}

// Activity starts at the first status event. Keep new chats and launched CLIs reachable before then.
export function sidebarThreads(
  { allThreads, storeData }: ActivityThreadSnapshot,
  names: StructuredChatTabNames,
  newTitle: string,
  isBotWorkspace: (workspace: Worktree) => boolean
) {
  const owners = getTerminalTabOwners(storeData.tabsByWorktree)
  const threads: SidebarThread[] = allThreads.filter((thread) => representedThread(thread, owners))
  const represented = new Set(threads.map((thread) => thread.tab.id))
  const keys = new Set(threads.map((thread) => thread.paneKey))
  function add(
    tab: TerminalTab,
    paneKey: string,
    agentType: string,
    host?: ExecutionHostId,
    paneEntry?: AgentPaneThread['paneEntry'],
    tabPaneKey?: string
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
    const title = tab.customTitle || (storeData.generatedTitlesEnabled && tab.generatedTitle)
    // A resumed session brings its own name; the tab's other names may describe an earlier one.
    const resumedName =
      paneEntry?.hasEarlierTurns &&
      (tab.customTitle?.trim() ||
        aiVaultTitleOfSession(tab.aiVaultTitle, agentType, paneEntry.providerSession?.id)?.title)
    threads.push({
      tab,
      paneKey,
      tabPaneKey,
      worktree,
      repo,
      agentType,
      paneEntry,
      paneTitle: paneEntry
        ? resumedName || paneTitleForEntry(paneEntry, tab, storeData.generatedTitlesEnabled)
        : title || newTitle,
      ...(paneEntry?.hasEarlierTurns && !resumedName && { standInTitle: true }),
      untitledChat: !paneEntry && !title && !!chatPaneKeySessionId(paneKey),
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
  // Reopening or compacting a conversation records no Activity event.
  function resumedEntry(paneKey: string, workspace: string) {
    const entry = storeData.agentStatusByPaneKey.get(paneKey)
    return entry?.hasEarlierTurns && (!entry.worktreeId || entry.worktreeId === workspace)
      ? entry
      : undefined
  }
  // An agent that opened its session but has no turn yet; its report clears the tab's launch agent.
  function idleAgent(paneKey: string, workspace: string) {
    const entry = storeData.agentStatusByPaneKey.get(paneKey)
    return entry?.state === 'done' &&
      entry.sessionBoundary &&
      !isProgramStatusRow(entry) &&
      !entry.orchestration &&
      (!entry.worktreeId || entry.worktreeId === workspace)
      ? entry.agentType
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
      const idle: { paneKey: string; agent: AgentPaneThread['agentType'] }[] = []
      for (const paneKey of storeData.agentStatusByPaneKey.keysForTab(tab.id)) {
        if (keys.has(paneKey) || chatPaneKeySessionId(paneKey)) {
          continue
        }
        const entry = clearedEntry(paneKey, worktreeId) ?? resumedEntry(paneKey, worktreeId)
        if (entry) {
          represented.add(tab.id)
          add(
            tab,
            paneKey,
            entry.agentType ?? tab.launchAgent ?? 'unknown',
            hosts.get(tab.id),
            entry
          )
        } else {
          const agent = idleAgent(paneKey, worktreeId)
          if (agent) {
            idle.push({ paneKey, agent })
          }
        }
      }
      const agent = tab.launchAgent ?? idle[0]?.agent
      if (!agent || represented.has(tab.id) || workerTabs.has(tab.id)) {
        continue
      }
      const launch = launchPaneKey(tab.id)
      if (idle.length === 1 && idle[0].agent === agent) {
        add(tab, idle[0].paneKey, agent, hosts.get(tab.id), undefined, launch)
      } else {
        // Never make one agent's button act on a sibling in a split tab.
        add(tab, launch, agent, hosts.get(tab.id))
      }
    }
  }
  // Filter after merging so a hidden agent cannot reappear as its tab's startup row.
  return threads
    .filter((thread) => visibleThread(thread, storeData, isBotWorkspace))
    .sort((a, b) => b.latestTimestamp - a.latestTimestamp)
}

export function placeUntitledChat(
  thread: AgentPaneThread,
  host: ExecutionHostId,
  moves: Map<string, { forget: () => void }>
) {
  const { worktreeId, id: tabId } = thread.tab
  const sessionId = chatPaneKeySessionId(thread.paneKey)
  const initial = useAppStore.getState()
  const profile = initial.activeOrcaProfileId
  const destination = initial.groupsByWorktree[worktreeId]?.find((group) => group.activeTabId)
  const source = initial.activeGroupIdByWorktree[worktreeId]
  if (!source || !destination?.activeTabId || source === destination.id) {
    return
  }

  const { id: groupId, activeTabId, tabOrder } = destination
  const stale = createThreadOwnerChangeCheck(host)
  const current = () => {
    const state = useAppStore.getState()
    const tab = selectFrontTab(state)
    const live = state.groupsByWorktree[worktreeId]
    return (
      !stale() &&
      tab?.contentType === 'agent-session' &&
      tab.worktreeId === worktreeId &&
      tab.id === tabId &&
      tab.entityId === sessionId &&
      tab.groupId === source &&
      structuredAgentSessionOwnerForTab(state, tab) === host &&
      resolveStructuredAgentSessionOwner(state, worktreeId) === host &&
      live.some((group) => group.id === source && group.tabOrder.includes(tabId)) &&
      live.some(
        (group) => group.id === groupId && group.activeTabId && !group.tabOrder.includes(tabId)
      )
    )
  }
  if (!current()) {
    return
  }
  const key = JSON.stringify([profile, host, worktreeId, sessionId, tabId, source, groupId])
  const index = tabOrder.indexOf(activeTabId) + 1
  const drop = { kind: 'move', tabId, groupId, index } as const
  if (!dropTabThroughLayoutOwner(worktreeId, drop, undefined, { moves, key, current })) {
    applyTabDropAsToday(worktreeId, drop)
  }
}
