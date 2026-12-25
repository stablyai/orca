import type { AgentPaneThread } from '../../activity/threads/activity-thread-types'
import type { SavedThread, SidebarThread } from './thread-record'
import type { ConfirmationDialogContextValue } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import {
  captureWorkspaceSelection,
  isWorkspaceSelected
} from '@/lib/workspace/ownership/active-workspace-host'
import { translate } from '@/i18n/i18n'
import { toast } from 'sonner'
import { getTerminalTabOwners } from '@/store/terminals/ownership/terminal-tab-owner-index'
import { parseAgentStatusPaneIdentity } from '../../../../../shared/agent-status/identity/agent-status-worktree-attribution'
import type { Worktree } from '../../../../../shared/worktree/types'
import { structuredTabPaneKey } from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'
import type { StructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import { findIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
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

// Activity starts at the first status event. Keep new chats and launched CLIs reachable before then.
export function sidebarThreads(
  { allThreads, storeData }: ActivityThreadSnapshot,
  names: StructuredChatTabNames,
  newTitle: string,
  isBotWorkspace: (workspace: Worktree) => boolean
) {
  const owners = getTerminalTabOwners(storeData.tabsByWorktree)
  const threads: SidebarThread[] = allThreads.filter(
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
    const title = tab.customTitle || (storeData.generatedTitlesEnabled && tab.generatedTitle)
    // A resumed session brings its own name; the tab's other names may describe an earlier one.
    const resumedName =
      paneEntry?.hasEarlierTurns &&
      (tab.customTitle?.trim() ||
        aiVaultTitleOfSession(tab.aiVaultTitle, agentType, paneEntry.providerSession?.id)?.title)
    threads.push({
      tab,
      paneKey,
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

export type PendingThreadOpen = {
  key: string
  onOpened?: () => void
  canJoin?: () => boolean
}

export async function openSavedThread(
  saved: SavedThread,
  signal: AbortSignal,
  confirm: ConfirmationDialogContextValue,
  request: PendingThreadOpen
) {
  cancelPendingBotThreadOpen()
  const intent = watchChatOpenIntent()
  const initial = useAppStore.getState()
  const selection = captureWorkspaceSelection(initial)
  const tab = selectFrontTab(initial)?.id
  const stale = createThreadOwnerChangeCheck(saved.host)
  const cancelled = () => signal.aborted || stale()
  request.canJoin = () =>
    !cancelled() && !intent.moved() && selectFrontTab(useAppStore.getState())?.id === tab
  try {
    const { reopenThread } = await import('./reopen-thread')
    if (request.canJoin()) {
      await reopenThread(saved, cancelled, signal, confirm, request)
    }
  } catch (error) {
    if (!cancelled() && isWorkspaceSelected(useAppStore.getState(), selection)) {
      toast.error(
        error instanceof Error
          ? error.message
          : translate('threads.reopenError', 'Could not reopen thread')
      )
    }
  } finally {
    intent.stop()
  }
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
