import { useLayoutEffect, useRef } from 'react'
import { selectSidebarShowingAgents } from '@/lib/activity-center-enabled'
import { readBots } from '@/lib/bot-catalog'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import { openAiVaultSessionLazily } from '@/lib/agent-session/open/open-ai-vault-session-lazily'
import { activateStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { activateAndRevealFolderWorkspaceWithOutcome } from '@/lib/workspace/activation/folder-workspace-activation'
import {
  canHidePoppedOut,
  currentWindowKey,
  currentWindowProjectScope,
  isSecondaryAppWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { getWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import { readRelayedWslCopies } from '@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-copies-in-use'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { useAppStore } from '@/store'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { getVisibleSidebarHostIdSet } from '#shared/sidebar-list/hosts/host-filtering'
import { STANDALONE_CHATS_GROUP_KEY } from '#shared/sidebar-list/sections/group-keys'
import { showsThreadListOnly } from '#shared/settings/unified-sidebar-view'
import { getPairedDeviceIdsByEnvironment } from '#shared/workspace-view/workspace-creator-visibility'
import {
  folderWorkspaceKey,
  getActiveSidebarWorkspaceId
} from '#shared/workspace/identity/workspace-scope'
import { composeWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { sidebarSectionVisibility } from '../sidebar-section-visibility'
import {
  setUnmountedStandaloneChatShortcutTargetsReader,
  setVisibleStandaloneChatShortcutTargets,
  type VisibleWorktreeShortcutTarget
} from '../worktree-list/listing/visible-worktrees'
import { showsStandaloneChatsSection } from './standalone-chat-routing'
import { readUnifiedSavedThreads } from './standalone-saved-threads'
import {
  selectStandaloneSidebarChats,
  type StandaloneSidebarChat
} from './standalone-sidebar-chats'

export function buildStandaloneChatShortcutTargets(
  chats: readonly StandaloneSidebarChat[],
  openChat: (chat: StandaloneSidebarChat) => Promise<void> | void
): VisibleWorktreeShortcutTarget[] {
  return chats.map((chat) => ({
    id: chat.workspaceKey,
    executionHostId: chat.hostId,
    open: () => {
      void openChat(chat)
    }
  }))
}

export function shouldIncludeUnmountedStandaloneChatShortcuts({
  popoutWindow,
  showingAgents,
  threadListOnly,
  threadsSectionShown,
  collapsed
}: {
  popoutWindow: boolean
  showingAgents: boolean
  threadListOnly: boolean
  threadsSectionShown: boolean
  collapsed: boolean
}): boolean {
  return (
    !collapsed &&
    showsStandaloneChatsSection({
      popoutWindow,
      showingAgents,
      threadListOnly,
      threadsSectionShown
    })
  )
}

function openUnmountedStandaloneChat(chat: StandaloneSidebarChat): void {
  if (!chat.isOpen && chat.reopenableThread?.chat) {
    void openAiVaultSessionLazily({
      structuredSession: {
        sessionId: chat.reopenableThread.chat,
        workspaceId: chat.workspaceKey
      },
      executionHostId: chat.hostId
    })
    return
  }
  const outcome = activateAndRevealFolderWorkspaceWithOutcome(chat.folderWorkspaceId, {
    executionHostId: chat.hostId,
    revealInSidebar: false
  })
  if ('opened' in outcome && chat.tabId && chat.sessionId) {
    activateStructuredAgentSessionTab({
      worktreeId: chat.workspaceKey,
      tabId: chat.tabId,
      sessionId: chat.sessionId,
      target: structuredAgentSessionTargetForHost(chat.hostId) ?? undefined
    })
  }
}

function readUnmountedStandaloneChatShortcutTargets(): VisibleWorktreeShortcutTarget[] {
  const state = useAppStore.getState()
  const projectScope = currentWindowProjectScope()
  const popoutWindow = isSecondaryAppWindow() || projectScope !== undefined
  const botsEnabled = selectBotsEnabled(state)
  const chosen = sidebarSectionVisibility(state.settings, botsEnabled)
  const showingAgents = !popoutWindow && selectSidebarShowingAgents(state)
  const threadListOnly = !popoutWindow && showsThreadListOnly(state.settings)
  const threadsSectionShown = !popoutWindow && !showingAgents && chosen.threads
  if (
    !shouldIncludeUnmountedStandaloneChatShortcuts({
      popoutWindow,
      showingAgents,
      threadListOnly,
      threadsSectionShown,
      collapsed: state.collapsedGroups.has(STANDALONE_CHATS_GROUP_KEY)
    })
  ) {
    return []
  }
  const thisWindowKey = currentWindowKey()
  const statuses = readRuntimeStatuses()
  const botHomeIdentities = new Set<string>()
  for (const bot of readBots()) {
    botHomeIdentities.add(
      composeWorktreeHostIdentity(bot.hostId, folderWorkspaceKey(bot.folderWorkspaceId))
    )
  }
  for (const group of readBotGroups()) {
    botHomeIdentities.add(
      composeWorktreeHostIdentity(group.hostId, folderWorkspaceKey(group.folderWorkspaceId))
    )
  }
  const hideWorkspacesFromOtherDevices = state.hideWorkspacesFromOtherDevices === true
  const partition = selectStandaloneSidebarChats({
    folders: selectFolderWorkspaces(state),
    unifiedTabsByWorktree: state.unifiedTabsByWorktree,
    groupsByWorktree: state.groupsByWorktree,
    activeGroupIdByWorktree: state.activeGroupIdByWorktree,
    savedThreadsByWorkspaceHost: readUnifiedSavedThreads(),
    recentlyClosedChatTabsByWorktree: state.recentlyClosedChatTabsByWorktree,
    agentStatusByPaneKey: state.agentStatusByPaneKey,
    acknowledgedAgentsByPaneKey: state.acknowledgedAgentsByPaneKey,
    runtimeAgentOrchestrationByPaneKey: state.runtimeAgentOrchestrationByPaneKey,
    botHomeIdentities,
    visibleHostIds: getVisibleSidebarHostIdSet(
      state.visibleWorkspaceHostIds,
      state.workspaceHostScope
    ),
    relayedWslCopies: readRelayedWslCopies(state, statuses),
    hidePoppedOutWorkspaces:
      state.hidePoppedOutWorkspaces === true &&
      canHidePoppedOut({ effectiveWindowKey: thisWindowKey }),
    windowOwnership: getWindowOwnershipIndex(),
    thisWindowKey,
    hideWorkspacesFromOtherDevices,
    pairedDeviceIdsByEnvironment: hideWorkspacesFromOtherDevices
      ? getPairedDeviceIdsByEnvironment(state.runtimeEnvironments, statuses)
      : undefined,
    activeWorkspaceKey: getActiveSidebarWorkspaceId(
      state.activeWorkspaceKey,
      state.activeWorktreeId
    ),
    activeWorkspaceExecutionHostId: state.activeWorkspaceExecutionHostId,
    activeTabId: state.activeTabId,
    untitledLabel: ''
  })
  return buildStandaloneChatShortcutTargets(partition.chats, openUnmountedStandaloneChat)
}

/** Publishes mounted standalone Chats rows to the shared Cmd/Ctrl+1-9 shortcut target order. */
export function usePublishStandaloneChatShortcutTargets({
  chats,
  archivedChats,
  collapsed,
  showArchivedList,
  openChat
}: {
  chats: readonly StandaloneSidebarChat[]
  archivedChats: readonly StandaloneSidebarChat[]
  collapsed: boolean
  showArchivedList: boolean
  openChat: (chat: StandaloneSidebarChat) => Promise<void>
}): void {
  const openChatRef = useRef(openChat)

  useLayoutEffect(() => {
    openChatRef.current = openChat
  }, [openChat])

  useLayoutEffect(() => {
    if (collapsed) {
      setVisibleStandaloneChatShortcutTargets([])
      return
    }
    const visibleChats = showArchivedList ? [...chats, ...archivedChats] : chats
    setVisibleStandaloneChatShortcutTargets(
      buildStandaloneChatShortcutTargets(visibleChats, (chat) => openChatRef.current(chat))
    )
  }, [archivedChats, chats, collapsed, showArchivedList])

  useLayoutEffect(
    () => () => {
      setVisibleStandaloneChatShortcutTargets(null)
    },
    []
  )
}

/** Registers the unmounted fallback reader in the main window so shortcuts still reach Chats when the sidebar is closed. */
export function useRegisterUnmountedStandaloneChatShortcutTargets(enabled: boolean): void {
  useLayoutEffect(() => {
    if (!enabled) {
      return
    }
    setUnmountedStandaloneChatShortcutTargetsReader(readUnmountedStandaloneChatShortcutTargets)
    return () => {
      setUnmountedStandaloneChatShortcutTargetsReader(null)
    }
  }, [enabled])
}
