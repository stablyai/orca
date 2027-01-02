import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { selectSidebarShowingAgents } from '@/lib/activity-center-enabled'
import { readBots } from '@/lib/bot-catalog'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import {
  ConfirmationDialogContext,
  type ConfirmationDialogContextValue
} from '@/lib/confirmation/confirmation-dialog-context'
import {
  canHidePoppedOut,
  currentWindowKey,
  currentWindowProjectScope,
  isSecondaryAppWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { getWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import { readRelayedWslCopies } from '@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-copies-in-use'
import { useAppStore } from '@/store'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useAppStoreKey } from '@/store/use-app-store-keys'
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
import { useUnifiedThreads } from '../threads/unified/unified-threads-store'
import {
  setUnmountedStandaloneChatShortcutTargetsReader,
  setVisibleStandaloneChatShortcutTargets,
  type VisibleWorktreeShortcutTarget
} from '../worktree-list/listing/visible-worktrees'
import {
  clearStandaloneChatsKeyboardCycleEntries,
  publishStandaloneChatsKeyboardCycleEntries,
  type StandaloneChatKeyboardCycleEntry
} from '../worktree-list/navigation/standalone-chats-keyboard-cycle-entries'
import {
  abortPendingStandaloneChatOpen,
  createStandaloneChatOpenDeps,
  executeStandaloneChatOpen,
  type StandaloneChatOpenDeps
} from './standalone-chat-open'
import { showsStandaloneChatsSection } from './standalone-chat-routing'
import {
  loadStandaloneProfileSavedThreads,
  readStandaloneSavedThreadsForProfile
} from './standalone-saved-threads'
import {
  selectStandaloneSidebarChats,
  type StandaloneSidebarChat
} from './standalone-sidebar-chats'

const NOOP_CONFIRM: ConfirmationDialogContextValue = () => Promise.resolve(false)

export function buildStandaloneChatShortcutTargets(
  chats: readonly StandaloneSidebarChat[],
  openChat: (chat: StandaloneSidebarChat) => Promise<void> | void
): VisibleWorktreeShortcutTarget[] {
  return chats.map((chat) => ({
    id: chat.workspaceKey,
    executionHostId: chat.hostId,
    entryKey: chat.key,
    ...(chat.isActive ? { isActive: true } : {}),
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

/** Routes unmounted shortcut activations through the exact same reopen, cancellation, and owner-check flow as mounted rows. */
export function openStandaloneChatFromShortcut({
  chat,
  onOpenChat,
  confirm,
  t,
  deps = createStandaloneChatOpenDeps()
}: {
  chat: StandaloneSidebarChat
  onOpenChat: () => void
  confirm: ConfirmationDialogContextValue
  t: Translate
  deps?: StandaloneChatOpenDeps
}): Promise<void> {
  return executeStandaloneChatOpen({ chat, onOpenChat, confirm, t, deps })
}

function readUnmountedStandaloneChatShortcutTargets(context: {
  readonly onOpenChat: () => void
  readonly confirm: ConfirmationDialogContextValue
  readonly t: Translate
}): VisibleWorktreeShortcutTarget[] {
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
    savedThreadsByWorkspaceHost: readStandaloneSavedThreadsForProfile(state.activeOrcaProfileId),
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
  return buildStandaloneChatShortcutTargets(partition.chats, (chat) =>
    openStandaloneChatFromShortcut({
      chat,
      onOpenChat: context.onOpenChat,
      confirm: context.confirm,
      t: context.t
    })
  )
}

/** Publishes mounted standalone Chats rows to both Cmd/Ctrl+1-9 shortcuts and Previous/Next workspace cycling. */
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
  const [owner] = useState(() => Symbol('standalone-chats-keyboard-cycle'))
  const latestRef = useRef({ chats, archivedChats, collapsed, showArchivedList, openChat })

  useLayoutEffect(() => {
    latestRef.current = { chats, archivedChats, collapsed, showArchivedList, openChat }
  }, [archivedChats, chats, collapsed, openChat, showArchivedList])

  useLayoutEffect(() => {
    if (collapsed) {
      setVisibleStandaloneChatShortcutTargets([])
      return
    }
    const visibleChats = showArchivedList ? [...chats, ...archivedChats] : chats
    setVisibleStandaloneChatShortcutTargets(
      buildStandaloneChatShortcutTargets(visibleChats, (chat) => latestRef.current.openChat(chat))
    )
  }, [archivedChats, chats, collapsed, showArchivedList])

  useLayoutEffect(() => {
    const readEntries = (): StandaloneChatKeyboardCycleEntry[] => {
      const current = latestRef.current
      if (current.collapsed) {
        return []
      }
      const visibleChats = current.showArchivedList
        ? [...current.chats, ...current.archivedChats]
        : current.chats
      return visibleChats.map((chat) => ({
        entryKey: chat.key,
        worktreeId: chat.workspaceKey,
        executionHostId: chat.hostId,
        isActive: chat.isActive,
        open: () => {
          void current.openChat(chat)
        }
      }))
    }
    publishStandaloneChatsKeyboardCycleEntries(owner, readEntries)
    return () => {
      clearStandaloneChatsKeyboardCycleEntries(owner)
      setVisibleStandaloneChatShortcutTargets(null)
    }
  }, [owner])
}

/** Registers the unmounted fallback reader in the main window so shortcuts still reach and resume Chats when closed. */
export function useRegisterUnmountedStandaloneChatShortcutTargets(
  enabled: boolean,
  onOpenChat: () => void
): void {
  const t = useTranslate()
  const confirm = useContext(ConfirmationDialogContext) ?? NOOP_CONFIRM
  const profileId = useAppStoreKey('activeOrcaProfileId')
  const unifiedActive = useUnifiedThreads((state) => state.actions !== null)
  const contextRef = useRef({ onOpenChat, confirm, t })

  useLayoutEffect(() => {
    contextRef.current = { onOpenChat, confirm, t }
  }, [confirm, onOpenChat, t])

  useEffect(() => {
    if (!enabled || unifiedActive || !profileId || typeof indexedDB === 'undefined') {
      return
    }
    void loadStandaloneProfileSavedThreads(profileId)
  }, [enabled, profileId, unifiedActive])

  useEffect(
    () => () => {
      abortPendingStandaloneChatOpen()
    },
    [profileId]
  )

  useLayoutEffect(() => {
    if (!enabled) {
      return
    }
    setUnmountedStandaloneChatShortcutTargetsReader(() =>
      readUnmountedStandaloneChatShortcutTargets(contextRef.current)
    )
    return () => {
      setUnmountedStandaloneChatShortcutTargetsReader(null)
    }
  }, [enabled])
}
